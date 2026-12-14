// Shared by the website and side panel. No deletion happens on open or cancel.
function setupHistoryDeletion({server, remove, onDeleted}){
  const trigger = document.getElementById('deleteHistory');
  const dialog = document.createElement('dialog');
  dialog.id = 'historyDialog';
  dialog.setAttribute('aria-labelledby', 'historyTitle');
  dialog.setAttribute('aria-describedby', 'historyScope');
  dialog.innerHTML = `
    <h2 id="historyTitle">Delete all analyses?</h2>
    <p id="historyScope">This permanently deletes every saved report, conversation, comic and set of memes for your current password or local profile on <strong></strong>. Anyone sharing that profile will lose access to those reports.</p>
    <p>Downloaded files, settings and usage counts will stay. You can’t undo this.</p>
    <p role="alert" hidden></p>
    <div><button type="button" autofocus>Cancel</button><button type="button" class="confirm-delete">Delete all analyses</button></div>`;
  document.body.append(dialog);
  const [cancel, confirm] = dialog.querySelectorAll('button');
  const error = dialog.querySelector('[role="alert"]');
  trigger.onclick = () => {
    error.hidden = true;
    dialog.querySelector('strong').textContent = server();
    dialog.showModal();
  };
  cancel.onclick = () => dialog.close();
  dialog.oncancel = event => { if (confirm.disabled) event.preventDefault(); };
  confirm.onclick = async () => {
    if (confirm.disabled) return;
    error.hidden = true;
    cancel.disabled = confirm.disabled = true;
    confirm.textContent = 'Deleting…';
    try {
      const result = await remove('/api/reports/delete', {confirm:true});
      if (!Number.isInteger(result.deleted)) throw new Error('Deletion could not be verified. Please retry.');
      await onDeleted(result.deleted ? 'All saved analyses deleted.' : 'No saved analyses to delete.');
      dialog.close();
    } catch (err){
      error.textContent = err.message || 'Could not delete all analyses. Please retry.';
      error.hidden = false;
    } finally {
      cancel.disabled = confirm.disabled = false;
      confirm.textContent = 'Delete all analyses';
    }
  };
}
