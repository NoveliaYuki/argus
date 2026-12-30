const send = async (headers) => {
  const res = await fetch('/api/work/answer', { method: 'POST', headers, body: JSON.stringify({ task: 'T-0' }) });
  return res.status + ' ' + (await res.text()).trim().slice(0, 80);
};
return { noToken: await send({}), wrongToken: await send({ 'X-Agent-Monitor-Token': 'wrong' }) };
