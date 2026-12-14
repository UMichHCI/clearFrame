const localServer = 'http://127.0.0.1:8000';

async function request(server, path, data){
  const { access } = await chrome.storage.session.get('access');
  const headers = {};
  if (access?.server === server && access.password){
    const bytes = new TextEncoder().encode('reader:' + access.password);
    headers.Authorization = 'Basic ' + btoa(String.fromCharCode(...bytes));
  }
  if (data) headers['Content-Type'] = 'application/json';
  let response;
  try {
    response = await fetch(server + path, {
      headers, method: data ? 'POST' : 'GET', body: data ? JSON.stringify(data) : undefined,
      credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(25000),
    });
  } catch {
    throw new Error('Cannot reach ClearFrame. Check the server address and browser permission.');
  }
  if (response.status === 401) throw new Error('Enter your ClearFrame access password in Settings.');
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload){
    const error = new Error(payload?.error || 'Could not open this report.');
    error.status = response.status;
    throw error;
  }
  return payload;
}
