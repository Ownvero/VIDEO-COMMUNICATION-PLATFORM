// Separate tab remains active after the toolbar action loses focus.
chrome.action.onClicked.addListener(() =>
  chrome.tabs.create({ url: chrome.runtime.getURL("index.html") }),
);
