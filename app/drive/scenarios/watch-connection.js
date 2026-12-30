const { on, store } = await import('/app/store.js');
window.__t = performance.now();
window.__log = [];
const at = () => Math.round((performance.now() - window.__t) / 100) / 10;
on('connection', (up) => window.__log.push(at() + 's ' + (up ? 'up' : 'down')));
on('snapshot', () => window.__log.push(at() + 's snapshot'));
return { connected: store.connected, opens: store.opens };
