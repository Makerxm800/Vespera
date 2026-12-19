chrome.storage.local.get(['installed', 'lastSeen'], (items) => {
  document.getElementById('status').textContent = items.installed ? 'Installed and storing data.' : 'Popup works.';
});
