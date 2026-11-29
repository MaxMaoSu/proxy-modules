// 过滤 Spotify 信息流响应里的广告 section（scrollsita / browsita）。
//
// 实现对照 SideloadLabs/EeveeSpotifyReincarnated 的 BrowsitaSectionStripper：
// 按 wire 格式遍历 protobuf，命中广告标记的 section 整段删除，其余字节原样保留。
// 与上游的差异：弱标记（advertisement / sponsored / promoted / marquee）需同段命中
// 两个才判定，顶层字段不做整段删除，避免误删正常内容或清空整个响应。
//
// scrollsita（正在播放页滚动流）不用 browsita 的外层容器布局，只做逐字段处理；
// browsita 先按外层容器切 section，布局不符时退回逐字段处理。

(() => {
  const TAG = "spotify-feed v3";

  // 强标记单独命中即可判定为广告；弱标记是普通英文词（歌单名里可能出现
  // "promoted picks"），必须同段出现两个不同弱标记才判定，避免误删正常内容。
  const STRONG = [
    "spotify:ad:", "open.spotify.com/ad/", "ad-formats", "adsproduct", "home-ads",
    "brand-ad", "leavebehind", "leave-behind", "premium-upsell", "premium_upsell",
    "premiumupsell", "referralsupsellcard", "aet.spotify.com",
  ].map((s) => s.toLowerCase());

  const WEAK = ["advertisement", "sponsored", "promoted", "marquee"].map((s) => s.toLowerCase());

  const INTENT = ["upsell", "upgrade", "subscribe", "premium", "promo", "promotion", "marketing", "offer"];
  // 只放结构性词；promo / promotion 与 INTENT 重合，会让 "promoted picks"
  // 这种正常文案同时命中意图与表面，造成误删。
  const SURFACE = ["banner", "card", "popup", "pop-up", "sheet", "interstitial"];
  const KEEP = ["filter", "chip", "pillar", "browse:chips"];

  // 不依赖 TextDecoder / TextEncoder / atob：脚本按 Surge 官方建议跑在 jsc，
  // 这三个 WebAPI 在 JSC 环境里不保证存在，自带实现才能让引擎选 jsc。
  function fromBase64(text) {
    if (typeof atob === "function") {
      const bin = atob(text);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    }
    const map = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    const clean = text.replace(/[^A-Za-z0-9+/]/g, "");
    const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
    let o = 0;
    for (let i = 0; i < clean.length; i += 4) {
      const a = map.indexOf(clean[i]);
      const b = map.indexOf(clean[i + 1]);
      const c = map.indexOf(clean[i + 2]);
      const d = map.indexOf(clean[i + 3]);
      out[o++] = (a << 2) | (b >> 4);
      if (c >= 0) out[o++] = ((b & 15) << 4) | (c >> 2);
      if (d >= 0) out[o++] = ((c & 3) << 6) | d;
    }
    return out.subarray(0, o);
  }

  function utf8Decode(bytes) {
    let out = "";
    let chunk = [];
    for (let i = 0; i < bytes.length; ) {
      const b = bytes[i++];
      let code = b;
      if (b >= 0xc0 && b < 0xe0 && i < bytes.length) {
        code = ((b & 0x1f) << 6) | (bytes[i++] & 0x3f);
      } else if (b >= 0xe0 && b < 0xf0 && i + 1 < bytes.length) {
        code = ((b & 0x0f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f);
      } else if (b >= 0xf0 && i + 2 < bytes.length) {
        code = ((b & 0x07) << 18) | ((bytes[i++] & 0x3f) << 12) |
          ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f);
      }
      if (code > 0xffff) {
        code -= 0x10000;
        chunk.push(0xd800 + (code >> 10), 0xdc00 + (code & 0x3ff));
      } else {
        chunk.push(code);
      }
      if (chunk.length >= 4096) {
        out += String.fromCharCode.apply(null, chunk);
        chunk = [];
      }
    }
    if (chunk.length) out += String.fromCharCode.apply(null, chunk);
    return out;
  }

  function utf8Encode(text) {
    const out = [];
    for (let i = 0; i < text.length; i++) {
      let code = text.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
        const low = text.charCodeAt(i + 1);
        code = 0x10000 + ((code - 0xd800) << 10) + (low - 0xdc00);
        i++;
      }
      if (code < 0x80) {
        out.push(code);
      } else if (code < 0x800) {
        out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
      } else if (code < 0x10000) {
        out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
      } else {
        out.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 0x3f),
          0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
      }
    }
    return new Uint8Array(out);
  }

  function toBytes(body) {
    if (body === undefined || body === null) throw new Error("empty body");
    if (ArrayBuffer.isView(body)) return new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
    if (body instanceof ArrayBuffer) return new Uint8Array(body);
    if (Array.isArray(body)) return new Uint8Array(body);
    if (typeof body === "string") {
      // 部分引擎把 JSON 响应按明文交出，base64 解出来会是乱码。
      const head = body.replace(/^\s+/, "").charAt(0);
      if (head === "{" || head === "[") return utf8Encode(body);
      return fromBase64(body);
    }
    throw new Error("unsupported body type: " + typeof body);
  }

  function readVarint(bytes, offset, end) {
    let value = 0;
    let shift = 1;
    for (let i = 0; i < 10 && offset < end; i++) {
      const byte = bytes[offset++];
      value += (byte & 0x7f) * shift;
      if (byte < 0x80) return { value, offset };
      shift *= 128;
    }
    return null;
  }

  function encodeVarint(value) {
    const out = [];
    do {
      const next = value % 128;
      value = Math.floor(value / 128);
      out.push(next | (value ? 0x80 : 0));
    } while (value);
    return new Uint8Array(out);
  }

  // 解析 [start, end) 内的字段；遇到非法字节返回 null，调用方按「不改动」处理。
  function parseFields(bytes, start, end) {
    const result = [];
    let pos = start;
    while (pos < end) {
      const tag = readVarint(bytes, pos, end);
      if (!tag) return null;
      const number = Math.floor(tag.value / 8);
      const wire = tag.value % 8;
      if (!number) return null;
      const fieldStart = pos;
      const tagEnd = tag.offset;
      let valueStart = tagEnd;
      let valueEnd = tagEnd;
      if (wire === 0) {
        const v = readVarint(bytes, tagEnd, end);
        if (!v) return null;
        valueEnd = v.offset;
      } else if (wire === 1) {
        if (tagEnd + 8 > end) return null;
        valueEnd = tagEnd + 8;
      } else if (wire === 5) {
        if (tagEnd + 4 > end) return null;
        valueEnd = tagEnd + 4;
      } else if (wire === 2) {
        const len = readVarint(bytes, tagEnd, end);
        if (!len) return null;
        valueStart = len.offset;
        if (valueStart + len.value > end) return null;
        valueEnd = valueStart + len.value;
      } else {
        return null;
      }
      result.push({ number, wire, start: fieldStart, tagEnd, valueStart, valueEnd, end: valueEnd });
      pos = valueEnd;
    }
    return result;
  }

  function contains(bytes, start, end, needle) {
    const n = needle.length;
    if (end - start < n) return false;
    const last = end - n;
    for (let i = start; i <= last; i++) {
      let hit = true;
      for (let k = 0; k < n; k++) {
        let c = bytes[i + k];
        if (c >= 0x41 && c <= 0x5a) c += 0x20;
        if (c !== needle.charCodeAt(k)) {
          hit = false;
          break;
        }
      }
      if (hit) return true;
    }
    return false;
  }

  function hits(bytes, start, end, list) {
    const out = [];
    for (const marker of list) {
      if (contains(bytes, start, end, marker)) out.push(marker);
    }
    return out;
  }

  // 整包预判：没有任何广告标记时直接放行，不解析。
  // 首页 87–93KB、嵌套深，逐字段判决在 JSC 下要 1 秒；这里用原生字符串查找，
  // 十几次 indexOf 即可判断，正常响应几乎零成本。
  function lowerText(bytes) {
    let out = "";
    const chunk = [];
    for (let i = 0; i < bytes.length; i++) {
      let c = bytes[i];
      if (c >= 0x41 && c <= 0x5a) c += 0x20;
      chunk.push(c);
      if (chunk.length >= 4096) {
        out += String.fromCharCode.apply(null, chunk);
        chunk.length = 0;
      }
    }
    if (chunk.length) out += String.fromCharCode.apply(null, chunk);
    return out;
  }

  function mayContainAd(text) {
    for (const m of STRONG) {
      if (text.indexOf(m) >= 0) return true;
    }
    let weak = 0;
    for (const m of WEAK) {
      if (text.indexOf(m) >= 0) weak++;
    }
    if (weak >= 2) return true;
    let intent = false;
    for (const m of INTENT) {
      if (text.indexOf(m) >= 0) {
        intent = true;
        break;
      }
    }
    if (!intent) return false;
    for (const m of SURFACE) {
      if (text.indexOf(m) >= 0) return true;
    }
    return false;
  }

  // 返回 null 表示保留；否则返回命中的标记，表示该段是广告。
  function verdict(bytes, start, end) {
    const strong = hits(bytes, start, end, STRONG);
    if (strong.length) return strong;
    const weak = hits(bytes, start, end, WEAK);
    if (weak.length >= 2) return weak;
    for (const keep of KEEP) {
      if (contains(bytes, start, end, keep)) return null;
    }
    const intent = hits(bytes, start, end, INTENT);
    if (!intent.length) return null;
    const surface = hits(bytes, start, end, SURFACE);
    if (!surface.length) return null;
    return intent.concat(surface);
  }

  // 逐字段处理：同一字段号出现多次时按兄弟节点单独删除；单例字段递归下探；
  // 递归不动且带硬标记的单例整段删除。任何无法解析的位置一律保留原字节。
  function dropAdFields(bytes, start, end, depth, state) {
    if (depth >= 24) return null;
    const fields = parseFields(bytes, start, end);
    if (!fields || !fields.length) return null;

    const counts = {};
    for (const f of fields) counts[f.number] = (counts[f.number] || 0) + 1;

    const drop = new Set();
    const replace = {};
    for (let i = 0; i < fields.length; i++) {
      const f = fields[i];
      if (f.wire !== 2) continue;
      const mark = verdict(bytes, f.valueStart, f.valueEnd);
      if (!mark) continue;
      if (counts[f.number] >= 2) {
        drop.add(i);
        state.dropped++;
        state.marks.add(mark.join("+"));
        continue;
      }
      const inner = dropAdFields(bytes, f.valueStart, f.valueEnd, depth + 1, state);
      if (inner) {
        replace[i] = inner;
        continue;
      }
      // 顶层单例字段整段删除等于清空整个响应，只在更内层允许这种兜底，
      // 解析失败时界面保持原样，不出现整页空白。
      if (depth > 0 && mark.some((m) => STRONG.indexOf(m) >= 0)) {
        drop.add(i);
        state.dropped++;
        state.marks.add(mark.join("+"));
      }
    }

    if (!drop.size && !Object.keys(replace).length) return null;

    const parts = [];
    for (let i = 0; i < fields.length; i++) {
      const f = fields[i];
      if (drop.has(i)) continue;
      if (replace[i]) {
        parts.push(bytes.subarray(f.start, f.tagEnd));
        parts.push(encodeVarint(replace[i].length));
        parts.push(replace[i]);
        continue;
      }
      parts.push(bytes.subarray(f.start, f.end));
    }
    let size = 0;
    for (const p of parts) size += p.length;
    const out = new Uint8Array(size);
    let offset = 0;
    for (const p of parts) {
      out.set(p, offset);
      offset += p.length;
    }
    return out;
  }

  // browsita / casita 的外层布局：0x0a 容器包多个 0x0a section。
  function stripContainer(bytes, state) {
    if (bytes.length < 2 || bytes[0] !== 0x0a) return null;
    const outer = readVarint(bytes, 1, bytes.length);
    if (!outer) return null;
    const containerStart = outer.offset;
    const containerEnd = containerStart + outer.value;
    if (containerEnd > bytes.length) return null;

    const kept = [];
    let pos = containerStart;
    while (pos < containerEnd) {
      if (bytes[pos] !== 0x0a) return null;
      const len = readVarint(bytes, pos + 1, containerEnd);
      if (!len) return null;
      const contentStart = len.offset;
      const contentEnd = contentStart + len.value;
      if (contentEnd > containerEnd) return null;
      const mark = verdict(bytes, contentStart, contentEnd);
      if (mark) {
        state.dropped++;
        state.marks.add(mark.join("+"));
      } else {
        kept.push(bytes.subarray(pos, contentEnd));
      }
      pos = contentEnd;
    }
    if (!state.dropped) return null;

    let size = 0;
    for (const p of kept) size += p.length;
    const container = new Uint8Array(size);
    let offset = 0;
    for (const p of kept) {
      container.set(p, offset);
      offset += p.length;
    }
    const tail = bytes.subarray(containerEnd);
    const head = [new Uint8Array([0x0a]), encodeVarint(container.length)];
    const out = new Uint8Array(head[0].length + head[1].length + container.length + tail.length);
    let o = 0;
    for (const p of head) {
      out.set(p, o);
      o += p.length;
    }
    out.set(container, o);
    out.set(tail, o + container.length);
    return out;
  }

  // ---- JSON 兜底 ---------------------------------------------------------
  function looksJson(bytes) {
    for (let i = 0; i < bytes.length && i < 16; i++) {
      const c = bytes[i];
      if (c === 0x20 || c === 0x0a || c === 0x0d || c === 0x09) continue;
      return c === 0x7b || c === 0x5b;
    }
    return false;
  }

  // 只看节点自身的字符串字段，不下探子对象：外层容器常把多个 section 包在同一个
  // 数组项里，按子树判定会把整页当成广告删掉。
  function ownIsAd(node) {
    const text = [];
    for (const key of Object.keys(node)) {
      const value = node[key];
      if (typeof value === "string") text.push(value.toLowerCase());
    }
    if (!text.length) return false;
    const joined = text.join("\n");
    for (const m of STRONG) {
      if (joined.indexOf(m) >= 0) return true;
    }
    let weak = 0;
    for (const m of WEAK) {
      if (joined.indexOf(m) >= 0) weak++;
    }
    return weak >= 2;
  }

  function pruneJson(node, state) {
    if (Array.isArray(node)) {
      // 先处理子层，再判断本项；容器项即使含广告子节点也不会被整项删除。
      for (let i = node.length - 1; i >= 0; i--) {
        pruneJson(node[i], state);
        const item = node[i];
        if (item && typeof item === "object" && !Array.isArray(item) && ownIsAd(item)) {
          node.splice(i, 1);
          state.dropped++;
          state.marks.add("json");
        }
      }
      return;
    }
    if (node && typeof node === "object") {
      for (const key of Object.keys(node)) pruneJson(node[key], state);
    }
  }

  // 对象根下所有数组都被删空时，页面同样没有内容；宁可放行。
  function allArraysEmpty(node, seen) {
    if (Array.isArray(node)) {
      seen.count++;
      if (node.length) return false;
      return true;
    }
    if (node && typeof node === "object") {
      for (const key of Object.keys(node)) {
        if (!allArraysEmpty(node[key], seen)) return false;
      }
    }
    return true;
  }

  function emptyJson(node) {
    if (Array.isArray(node)) return node.length === 0;
    if (node && typeof node === "object") {
      if (Object.keys(node).length === 0) return true;
      const seen = { count: 0 };
      return allArraysEmpty(node, seen) && seen.count > 0;
    }
    return false;
  }

  function isEmptyPayload(bytes) {
    if (!bytes || bytes.length === 0) return true;
    if (bytes.length === 2 && bytes[0] === 0x0a && bytes[1] === 0x00) return true;
    if (bytes.length === 2 && bytes[0] === 0x5b && bytes[1] === 0x5d) return true;
    if (bytes.length === 2 && bytes[0] === 0x7b && bytes[1] === 0x7d) return true;
    return false;
  }

  let result = null;
  let note = "";
  try {
    const url = $request.url || "";
    const status = $response.status;
    if (status !== undefined && Number(status) !== 200) {
      note = "status " + status + ", passthrough";
    } else if (url.indexOf("/casita/v1/feeds") >= 0) {
      note = "feeds list, passthrough";
    } else {
      const bytes = toBytes($response.body);
      const state = { dropped: 0, marks: new Set() };
      if (!mayContainAd(lowerText(bytes))) {
        note = "len=" + bytes.length + " no markers, skip";
      } else {
        if (looksJson(bytes)) {
          const data = JSON.parse(utf8Decode(bytes));
          pruneJson(data, state);
          if (state.dropped && !emptyJson(data)) result = utf8Encode(JSON.stringify(data));
          if (state.dropped && !result) state.marks.add("empty->passthrough");
        } else if (url.indexOf("/scrollsita/") >= 0) {
          result = dropAdFields(bytes, 0, bytes.length, 0, state);
        } else {
          result = stripContainer(bytes, state) || dropAdFields(bytes, 0, bytes.length, 0, state);
        }
        // 删完变成空响应说明整包被判成广告，真实信息流不会这样；宁可放行，
        // 也不把页面清空。空容器 `0a00` 与空 JSON `[]` / `{}` 同样按空处理。
        if (result && isEmptyPayload(result)) {
          result = null;
          state.marks.add("empty->passthrough");
        }
        note = "len=" + bytes.length + " dropped=" + state.dropped +
          " marks=" + Array.from(state.marks).slice(0, 4).join(",");
      }
    }
  } catch (e) {
    note = "error " + (e && e.message ? e.message : String(e));
  }

  console.log(TAG + " " + note + " url=" + ($request.url || ""));
  $done(result ? { body: result } : {});
})();
