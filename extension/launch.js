// Document state is authoritative even after MV3 suspends the worker. Only
// recorder tabs answer this private message. No permission to read site URLs.
async function currentTake() {
  try {
    return await chrome.runtime.sendMessage("ownvero:query");
  } catch {
    return undefined;
  }
}
async function refresh() {
  const take = await currentTake();
  await chrome.action.setBadgeBackgroundColor({
    color: take?.paused ? "#555360" : "#bc341f",
  });
  await chrome.action.setBadgeText({
    text: take ? (take.paused ? "Ⅱ" : "REC") : "",
  });
  await chrome.action.setTitle({
    title: take ? "Return to your recording" : "Open Ownvero Recorder",
  });
  return take;
}
chrome.runtime.onMessage.addListener((message, sender) => {
  if (message === "ownvero:refresh" && sender.id === chrome.runtime.id)
    void refresh();
});
chrome.tabs.onRemoved.addListener(async () => {
  if (await chrome.action.getBadgeText({})) await refresh();
});
chrome.action.onClicked.addListener(async () => {
  const take = await refresh();
  if (Number.isInteger(take?.id)) {
    try {
      const tab = await chrome.tabs.update(take.id, { active: true });
      await chrome.windows.update(tab.windowId, { focused: true });
      return;
    } catch {
      // Recording tab closed between the query and activation.
    }
  }
  await chrome.tabs.create({ url: chrome.runtime.getURL("index.html") });
});
