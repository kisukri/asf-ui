const LINK_RES = [
  /store\.steampowered\.com\/(?:agecheck\/)?app\/(\d+)/i,
  /steamcommunity\.com\/app\/(\d+)/i,
  /steamdb\.info\/app\/(\d+)/i,
  /s\.team\/a\/(\d+)/i,
  /steam:\/\/(?:run|rungameid|store)\/(\d+)/i,
];

export function parseAppId(text) {
  text = String(text || '').trim();
  let v = null;
  if (/^\d{1,10}$/.test(text)) v = Number(text);
  else for (const re of LINK_RES) { const m = text.match(re); if (m) { v = Number(m[1]); break; } }
  return v && v > 0 && v <= 4294967295 ? v : null;
}

export function parseMany(text) {
  const ids = [], bad = [];
  for (const part of String(text || '').split(/[\s,，;；、]+/)) {
    if (!part) continue;
    const id = parseAppId(part);
    if (id) { if (!ids.includes(id)) ids.push(id); } else bad.push(part);
  }
  return { ids, bad };
}
