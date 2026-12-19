document.documentElement.dataset.vesperaSample = 'ran';
chrome.storage.local.set({ lastSeen: location.href });
chrome.runtime.sendMessage({ type: 'sample-seen', url: location.href });
