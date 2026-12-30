const list = await (await fetch('/api/prdrafts')).json();
const draft = list.drafts.find((d) => /diagram/.test(d.title)) || list.drafts[0];
if (!draft) return { drafts: 0 };
location.hash = '#/pr-previews/' + draft.id;
return { drafts: list.drafts.length, opened: draft.title };
