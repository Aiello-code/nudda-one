// A steady heartbeat. Browsers slow timers right down in background tabs, but not timers
// inside a worker, so this keeps Michel checking while you work in another tab.
let id = null;
onmessage = (e) => {
  clearInterval(id);
  if (e.data > 0) id = setInterval(() => postMessage(0), e.data);
};
