"""Single-server report store. AWS and local modes use the same item keys."""
import json
import os
import sqlite3
import threading
import time
from pathlib import Path


class LocalStore:
    def __init__(self, path="data/clearframe.sqlite"):
        Path(path).parent.mkdir(parents=True, exist_ok=True)
        self.db = sqlite3.connect(path, check_same_thread=False)
        self.lock = threading.Lock()
        self.db.execute("CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY, expires INTEGER, value TEXT)")

    def put(self, group, key, item):
        with self.lock, self.db:
            self.db.execute("DELETE FROM items WHERE expires <= ?", (int(time.time()),))
            self.db.execute("INSERT OR REPLACE INTO items VALUES (?, ?, ?)",
                            (group + key, item["expires_at"], json.dumps(item)))

    def get(self, group, key):
        with self.lock:
            row = self.db.execute("SELECT value FROM items WHERE id=? AND expires>?",
                                  (group + key, int(time.time()))).fetchone()
        return json.loads(row[0]) if row else None

    def save(self, report_id, data, expires):
        self.put("files", report_id, {"data": data, "expires_at": expires})

    def load(self, report_id):
        return self.get("files", report_id)["data"]

    def delete_reports(self, owner):
        with self.lock, self.db:
            rows = self.db.execute(
                "SELECT substr(id, 8), json_extract(value, '$.article_hash') FROM items "
                "WHERE id LIKE 'reports%' AND json_extract(value, '$.owner') = ?", (owner,)
            ).fetchall()
            for rid, digest in rows:
                self.db.executemany("DELETE FROM items WHERE id = ?",
                                    [("reports" + rid,), ("files" + rid,), ("reportscache:" + digest,)])
            return [rid for rid, _ in rows]


class AWSStore:
    def __init__(self):
        import boto3
        region = os.environ["AWS_DEFAULT_REGION"]
        self.tables = {name: os.environ["CLEARFRAME_" + name.upper() + "_TABLE"]
                       for name in ("reports", "usage")}
        self.bucket = os.environ["CLEARFRAME_BUCKET"]
        self.s3 = boto3.client("s3", region_name=region)
        self.db = boto3.client("dynamodb", region_name=region)

    def put(self, group, key, item):
        from boto3.dynamodb.types import TypeSerializer
        encode = TypeSerializer().serialize
        self.db.put_item(TableName=self.tables[group],
                         Item={k: encode(v) for k, v in dict(item, id=key).items()})

    def get(self, group, key):
        from boto3.dynamodb.types import TypeDeserializer
        result = self.db.get_item(TableName=self.tables[group], Key={"id": {"S": key}}, ConsistentRead=True)
        if "Item" not in result:
            return None
        decode = TypeDeserializer().deserialize
        item = {k: decode(v) for k, v in result["Item"].items() if k != "id"}
        # All numeric fields are integers, including costs in millionths of a dollar.
        if item["expires_at"] > time.time():
            return json.loads(json.dumps(item, default=int))

    def save(self, report_id, data, expires):
        self.s3.put_object(Bucket=self.bucket, Key=f"reports/{report_id}.json",
                           Body=json.dumps(data, ensure_ascii=False).encode(),
                           ContentType="application/json", ServerSideEncryption="AES256")

    def load(self, report_id):
        obj = self.s3.get_object(Bucket=self.bucket, Key=f"reports/{report_id}.json")
        return json.loads(obj["Body"].read())

    def delete_reports(self, owner):
        table = self.tables["reports"]
        pages = self.db.get_paginator("scan").paginate(
            TableName=table, ConsistentRead=True,
            FilterExpression="#owner = :owner", ExpressionAttributeNames={"#owner": "owner"},
            ExpressionAttributeValues={":owner": {"S": owner}}, ProjectionExpression="id, article_hash",
        )
        rows = [(item["id"]["S"], item["article_hash"]["S"]) for page in pages for item in page["Items"]]
        for rid, digest in rows:
            # Keep the ownership record until the file and cache have been removed
            # so an interrupted deletion can be retried.
            self.db.delete_item(TableName=table, Key={"id": {"S": "cache:" + digest}})
            self.s3.delete_object(Bucket=self.bucket, Key=f"reports/{rid}.json")
            self.db.delete_item(TableName=table, Key={"id": {"S": rid}})
        return [rid for rid, _ in rows]


def make_store():
    mode = os.getenv("CLEARFRAME_STORAGE", "local")
    if mode == "aws":
        return AWSStore()
    if mode == "local":
        return LocalStore()
    raise ValueError("CLEARFRAME_STORAGE must be aws or local")
