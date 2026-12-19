chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local.set({ installed: true });
  chrome.action.setBadgeText({ text: '1' });
});
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === 'sample-seen') sendResponse({ ok: true });
});
