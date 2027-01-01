// The pages of the sign-in, in Korean and English. They decide nothing.
export const esc = (v: string) => v.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// The person approving reads this page: Korean when the browser's first language is Korean, English otherwise.
export const PAGE_TEXT = {
  ko: {
    brand: '마당',
    title: 'madang 연결 승인',
    heading: 'Dot 메일박스 연결 승인',
    client: '요청한 앱',
    tokenTo: '토큰 전달 대상',
    scope: '권한',
    defaultScope: '(기본)',
    selfRegistered: '자체 등록 클라이언트, 이름 미검증',
    loopback: '이 컴퓨터의 로컬 앱',
    dotChoose: '연결할 Dot 라벨',
    dotHelp: 'Dot 라벨은 이 연결의 메일과 구독을 받는 수신 ID이며, ChatGPT에서 정한 커넥터 이름과는 별개입니다.',
    dotHelpMany: '새 계정이나 워크스페이스는 아직 쓰지 않은 라벨을 고르세요. 이미 쓰는 라벨을 고르면 비밀번호를 확인한 뒤 빈 라벨을 추천합니다. 다시 연결할 때는 이전 라벨을 고르세요.',
    dotHelpOne: '이 서버의 라벨은 하나라서 한 번에 한 계정만 연결됩니다. 다른 계정이나 워크스페이스를 연결하려면 먼저 서버에 Dot 라벨을 추가하세요.',
    passphrase: '마스터 비밀번호',
    // The approve button of a server with one label names it: before + label + after.
    approveAs: ['', ' 라벨로 연결 허용'],
    approveSelected: '선택한 라벨로 연결 허용',
    deny: '거부',
    closed: ['마당에서 ‘새 연결’을 누르세요', '새 연결은 마당의 ‘새 연결’ 창이 열려 있는 5분 동안만 받습니다. PC에서는 마당 설정의 Dot 탭에서 ‘새 연결’을, 등록한 휴대폰에서는 작업 콘솔의 ‘콘솔 설정 → Dot 연결’을 누른 뒤 아래를 누르세요.', '다시 시도'],
    waiting: '마당에서 허용하세요',
    script: '이 페이지를 쓰려면 브라우저에서 JavaScript를 켜세요.',
    compare: '마당의 ‘새 연결’ 창에 같은 번호가 보이면 거기서 허용하세요.',
    codeLabel: '확인 번호',
    pending: '허용을 기다리는 중…',
    approved: '허용했습니다. ChatGPT로 돌아갑니다…',
    denied: '마당에서 거절했습니다. ChatGPT에서 다시 연결하세요.',
    expired: '시간이 지났습니다. 마당에서 ‘새 연결’을 다시 누르고 ChatGPT에서 다시 연결하세요.',
    full: ['기다리는 요청이 많음', '마당의 ‘새 연결’ 창에 요청이 이미 많이 있습니다. 거기서 거절한 뒤 ChatGPT에서 다시 연결하세요.'],
    connectorLocked: '원격 접속이 잠겨 있습니다. PC의 마당 설정 → 보안과 기기에서 잠금을 푼 뒤 다시 연결하세요.',
    tooMany: ['요청이 너무 많음', '요청이 너무 많습니다. 잠시 뒤 다시 시도하세요.'],
    notAllowed: ['허용되지 않음', '허용되지 않은 클라이언트입니다: '],
    locked: ['잠김', '비밀번호 실패가 많아 잠시 잠겼습니다. 15분 뒤 다시 시도하세요.'],
    invalidLabel: ['잘못된 Dot 라벨', '다음 중 하나를 고르세요: '],
    wrongPassphrase: '비밀번호가 맞지 않습니다.',
    labelsChanged: ['Dot 라벨이 바뀜', '로그인을 다시 시작하세요.'],
    inUse: ['사용 중인 Dot 라벨', (dot: string, free = '') => `${dot}에는 이미 연결이 있습니다. ` + (free ? `대신 비어 있는 라벨을 골라 두었습니다: ${free}` : '다른 라벨을 고르세요.')],
    reserved: ['예약된 Dot 라벨', (dot: string) => `${dot}은(는) 예약되어 있습니다. 다른 라벨로 로그인을 다시 시작하세요.`],
    error: '오류',
    invalidRequest: '연결 요청이 올바르지 않습니다. 자세한 내용: ',
    unknownClient: '클라이언트를 확인할 수 없습니다.',
    restart: 'ChatGPT에서 연결을 다시 시작하세요.',
  },
  en: {
    brand: 'Madang',
    title: 'Approve madang connection',
    heading: 'Approve Dot mailbox connection',
    client: 'Requesting app',
    tokenTo: 'Token goes to',
    scope: 'Scope',
    defaultScope: '(default)',
    selfRegistered: 'self-registered client, name not verified',
    loopback: 'a local app on this computer',
    dotChoose: 'Dot label for this connection',
    dotHelp: 'The Dot label is the recipient ID for this connection\'s mail and subscriptions, separate from the connector name you chose in ChatGPT.',
    dotHelpMany: 'For a new account or workspace, choose an unused label. If the label is in use, a free one is suggested after the password. When reconnecting, choose your previous label.',
    dotHelpOne: 'This server has one label, so it holds one account at a time. To connect another account or workspace, add a Dot label on the server first.',
    passphrase: 'Master password',
    approveAs: ['Allow as ', ''],
    approveSelected: 'Allow with the selected label',
    deny: 'Deny',
    closed: ['Press ‘New connection’ in Madang', 'Madang accepts a new connection only during the five minutes its ‘New connection’ window is open. On your PC, press ‘New connection’ in the Dot tab of Madang settings; on a registered phone, press ‘Console settings → Connect a Dot’ in the work console. Then press the button below.', 'Try again'],
    waiting: 'Allow this in Madang',
    script: 'Turn on JavaScript in your browser to use this page.',
    compare: 'When the ‘New connection’ window in Madang shows the same number, allow it there.',
    codeLabel: 'Confirmation number',
    pending: 'Waiting for you to allow it…',
    approved: 'Allowed. Going back to ChatGPT…',
    denied: 'It was denied in Madang. Connect again in ChatGPT.',
    expired: 'The time ran out. Press ‘New connection’ in Madang again, then connect again in ChatGPT.',
    full: ['Too many requests waiting', 'The ‘New connection’ window in Madang already has many requests. Deny them there, then connect again in ChatGPT.'],
    connectorLocked: 'Remote access is locked. Unlock it in Madang settings → Security and devices on the PC, then connect again.',
    tooMany: ['Too many requests', 'Too many requests. Try again in a moment.'],
    notAllowed: ['Not allowed', 'This client is not allowed: '],
    locked: ['Locked', 'Too many wrong passphrases. Try again in 15 minutes.'],
    invalidLabel: ['Invalid Dot label', 'Choose one of: '],
    wrongPassphrase: 'The passphrase is wrong.',
    labelsChanged: ['Dot labels changed', 'Restart sign-in.'],
    inUse: ['Dot label in use', (dot: string, free = '') => `${dot} already has a grant. ` + (free ? `The free label ${free} is now selected.` : 'Choose a different label.')],
    reserved: ['Dot label reserved', (dot: string) => `${dot} is reserved. Restart sign-in with another label.`],
    error: 'Error',
    invalidRequest: 'The connection request is not valid. Detail: ',
    unknownClient: 'The client could not be verified.',
    restart: 'Start the connection again in ChatGPT.',
  },
} as const;

export type Lang = keyof typeof PAGE_TEXT;

export const pageLang = (request: Request): Lang => (/^\s*ko\b/i.test(request.headers.get('Accept-Language') ?? '') ? 'ko' : 'en');

const MARK = '<svg class="mark" viewBox="0 0 32 32" width="28" height="28" aria-hidden="true" focusable="false"><path d="M5 13V5h9M18 5h9v8M27 19v8h-9M14 27H5v-8" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/><circle cx="16" cy="16" r="3.2" fill="currentColor"/></svg>';

// Static styles in the Host and Work console tokens.
const PAGE_CSS =
  ':root{color-scheme:light dark;--bg:#f5f3ee;--surface:#fffefb;--sunken:#ece9e2;--ink:#1b2421;--ink-2:#4d5a55;--ink-3:#75817c;--line:#dcd8cf;--line-strong:#c3beb2;' +
  '--accent:#0d6e64;--accent-ink:#fff;--accent-soft:#dcefeb;--accent-line:#8cc5bc;--ask:#8a5300;--ask-soft:#fbf0dc;--ask-line:#e7c486;--danger:#b3261e;--danger-soft:#fbe9e7;--ring:#0d6e64;' +
  '--shadow:0 1px 2px rgb(27 36 33/.06),0 8px 24px -12px rgb(27 36 33/.18);--font:"Pretendard Variable",Pretendard,-apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Noto Sans KR","Malgun Gothic",system-ui,sans-serif;' +
  '--mono:ui-monospace,"SF Mono","Cascadia Mono",Consolas,"D2Coding",monospace}' +
  '@media (prefers-color-scheme:dark){:root{--bg:#101513;--surface:#171e1b;--sunken:#0c100f;--ink:#e6ebe8;--ink-2:#b0bbb6;--ink-3:#85918c;--line:#26302c;--line-strong:#37443f;' +
  '--accent:#5cc3b3;--accent-ink:#06201c;--accent-soft:#15332e;--accent-line:#2b6159;--ask:#f0bd63;--ask-soft:#2a2213;--ask-line:#5e4820;--danger:#f2877e;--danger-soft:#34191a;--ring:#7fd6c8;' +
  '--shadow:0 1px 2px rgb(0 0 0/.3),0 10px 28px -14px rgb(0 0 0/.6)}}' +
  '*,*::before,*::after{box-sizing:border-box}html{-webkit-text-size-adjust:100%;text-size-adjust:100%}' +
  'body{margin:0;min-height:100vh;min-height:100dvh;display:grid;place-items:center;padding:max(24px,env(safe-area-inset-top)) 16px max(24px,env(safe-area-inset-bottom));' +
  'background:var(--bg);color:var(--ink);font:16px/1.55 var(--font);letter-spacing:-.01em;word-break:keep-all;overflow-wrap:anywhere;-webkit-font-smoothing:antialiased}' +
  'h1,h2,p,dl,dd{margin:0}[hidden]{display:none!important}' +
  '.card{width:100%;max-width:440px;display:grid;gap:18px;padding:28px 24px;background:var(--surface);border:1px solid var(--line);border-radius:14px;box-shadow:var(--shadow)}' +
  '.brand{display:flex;align-items:center;gap:8px;font-size:15px;font-weight:700}.mark{color:var(--accent);flex:none}' +
  'h1{margin-top:2px;font-size:23px;line-height:1.35;font-weight:700;letter-spacing:-.03em}' +
  '.wait{display:grid;gap:12px;line-height:1.6}.wait .code{margin-bottom:6px}.lede{font-size:15px}.hint{color:var(--ink-3);font-size:13px;line-height:1.5}' +
  'code{font-family:var(--mono);font-size:.88em;padding:1px 6px;border-radius:6px;background:var(--sunken);border:1px solid var(--line);word-break:break-all}' +
  '.req{display:grid;gap:10px;padding:14px 16px;border-radius:12px;background:var(--sunken);border:1px solid var(--line)}' +
  '.req div{display:grid;gap:1px}.req dt{font-size:12px;font-weight:650;color:var(--ink-3)}.req dd{font-size:15px;color:var(--ink)}.req dd b{font-weight:680}' +
  '.req .sub{color:var(--ink-2)}.tag{display:inline-block;margin:2px 0 0;padding:1px 8px;border-radius:999px;font-size:12px;font-weight:650;color:var(--ask);background:var(--ask-soft);border:1px solid var(--ask-line)}' +
  '.callout{padding:10px 14px;border-radius:12px;font-size:14px;font-weight:550;color:var(--danger);background:var(--danger-soft);border:1px solid color-mix(in srgb,var(--danger) 35%,transparent)}' +
  '.callout.wait{color:var(--ask);background:var(--ask-soft);border-color:var(--ask-line)}' +
  'form{display:grid;gap:18px}.field{display:grid;gap:8px}' +
  '.field>.title{display:flex;align-items:center;gap:8px;padding:0;font-size:15px;font-weight:680;color:var(--ink)}' +
  '.step{display:inline-grid;place-items:center;width:22px;height:22px;border-radius:50%;background:var(--accent);color:var(--accent-ink);font-size:12px;font-weight:750;flex:none}' +
  'input[type=password],select{width:100%;min-height:46px;padding:0 14px;border:1px solid var(--line-strong);border-radius:10px;background:var(--surface);color:inherit;font:16px var(--mono)}input[type=password]{letter-spacing:.12em}select{font-weight:650;text-overflow:ellipsis}' +
  '.only{font:650 16px var(--mono);word-break:break-all}' +
  'input[type=password]:focus-visible,select:focus-visible{outline:2px solid var(--ring);outline-offset:0;border-color:var(--ring)}' +
  '.actions{display:grid;gap:8px}@media (min-width:30rem){.actions{grid-template-columns:1fr auto}}' +
  'button,a.primary{display:inline-flex;align-items:center;justify-content:center;gap:4px;min-height:48px;padding:6px 18px;border:1px solid var(--line-strong);border-radius:10px;' +
  'background:var(--surface);color:var(--ink);font:inherit;font-size:15px;font-weight:650;line-height:1.3;text-align:center;cursor:pointer;touch-action:manipulation;transition:background-color .15s,border-color .15s}' +
  'button:hover{background:var(--sunken)}button:active{transform:translateY(1px)}button:focus-visible{outline:2px solid var(--ring);outline-offset:2px}' +
  'a.primary{text-decoration:none}button.primary,a.primary{background:var(--accent);border-color:var(--accent);color:var(--accent-ink);font-size:16px}button.primary:hover{background:color-mix(in srgb,var(--accent) 86%,var(--ink))}' +
  'button b{font-family:var(--mono);font-weight:750;overflow-wrap:anywhere;word-break:break-all}' +
  '.code{padding:14px 8px;border-radius:10px;background:var(--sunken);font-size:44px;font-weight:700;line-height:1.2;letter-spacing:.04em;font-variant-numeric:tabular-nums;text-align:center;white-space:nowrap}' +
  '.state{display:flex;align-items:center;gap:8px;min-height:24px;color:var(--ink-2);font-size:15px}' +
  '.state::before{content:"";width:16px;height:16px;flex:none;border:2px solid var(--line-strong);border-top-color:var(--accent);border-radius:50%;animation:turn 1s linear infinite}' +
  '.state.bad{color:var(--danger)}.state.bad::before{display:none}@keyframes turn{to{transform:rotate(1turn)}}' +
  '.note{color:var(--ink-2)}' +
  '@media (forced-colors:active){.step,.tag{border:1px solid}}' +
  '@media (prefers-reduced-motion:reduce){*{transition:none!important;animation:none!important}}';

export function page(lang: Lang, title: string, inner: string, status = 200, headers?: Headers, script = ''): Response {
  const h = headers ?? new Headers();
  const nonce = script && crypto.randomUUID();
  h.set('Content-Type', 'text/html; charset=utf-8');
  h.set('Content-Language', lang);
  h.set('Vary', 'Accept-Language');
  h.set('X-Frame-Options', 'DENY');
  h.set('Referrer-Policy', 'same-origin');
  // form-action also governs the redirect after the POST, which goes to the client's redirect_uri (chatgpt.com).
  h.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https:; frame-ancestors 'none'" +
    (script && `; script-src 'nonce-${nonce}'; connect-src 'self'`));
  h.set('Cache-Control', 'no-store');
  return new Response(
    `<!doctype html><html lang="${lang}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
      `<meta name="color-scheme" content="light dark"><title>${esc(title)}</title><style>${PAGE_CSS}</style>` +
      `<main class="card"><div class="brand">${MARK}<span>${PAGE_TEXT[lang].brand}</span></div>${inner}</main>` + (script && `<script nonce="${nonce}">${script}</script>`),
    { status, headers: h },
  );
}

/** A short page for a refusal or failure: its title as heading and one message (trusted HTML). */
export function notice(lang: Lang, title: string, message: string, status: number): Response {
  return page(lang, title, `<h1>${esc(title)}</h1><p class="note">${message}</p>`, status);
}

const hiddenFields = (handle: string, scopes: string[]) =>
  `<input type="hidden" name="handle" value="${esc(handle)}">` +
  scopes.map((s) => `<input type="hidden" name="scope" value="${esc(s)}">`).join('');

export const scopeList = (lang: Lang, scopes: string[]) =>
  scopes.length ? scopes.map((s) => `<code>${esc(s)}</code>`).join(' ') : PAGE_TEXT[lang].defaultScope;

export const row = (term: string, detail: string) => `<div><dt>${term}</dt><dd>${detail}</dd></div>`;

// Asks every two seconds whether the owner has allowed this sign-in and then goes on by itself. A tab in the background asks too:
// the owner is looking at the window of Madang meanwhile.
const WAIT_SCRIPT = `(() => {
  const form = document.forms[0], line = document.getElementById('state');
  const ask = async () => {
    let state = 'pending';
    try {
      const r = await fetch('/authorize/status', {method: 'POST', body: new URLSearchParams({handle: form.elements.handle.value})});
      if (r.ok) state = (await r.json()).state;
    } catch {}
    if (state === 'pending') return void setTimeout(ask, 2000);
    line.textContent = line.dataset[state];
    if (state === 'approved') return void form.submit();
    line.classList.add('bad');
    for (const p of document.querySelectorAll('.code, .lede')) p.hidden = true;
  };
  setTimeout(ask, 2000);
})();`;

/** The connection window is not open. The link loads this same sign-in again. */
export function closedPage(lang: Lang, url: URL): Response {
  const [title, message, again] = PAGE_TEXT[lang].closed;
  return page(lang, title, `<h1>${title}</h1><p class="note">${message}</p><div class="actions"><a class="primary" href="${esc(url.pathname + url.search)}">${again}</a></div>`, 403);
}

/** The page while the owner decides in the connection window. */
export function waitPage(lang: Lang, handle: string, scopes: string[], code: string, headers: Headers): Response {
  const text = PAGE_TEXT[lang];
  return page(lang, text.waiting, `<h1>${text.waiting}</h1>` +
    `<div class="wait"><p class="code" aria-label="${text.codeLabel} ${[...code].join(' ')}">${code.slice(0, 3)} ${code.slice(3)}</p>` +
    `<p class="lede">${text.compare}</p>` +
    `<p class="state" id="state" role="status" data-approved="${text.approved}" data-denied="${text.denied}" data-expired="${text.expired}">${text.pending}</p><noscript><p class="lede">${text.script}</p></noscript></div>` +
    `<form method="post" action="/authorize" hidden>${hiddenFields(handle, scopes)}<input type="hidden" name="decision" value="check"></form>`, 200, headers, WAIT_SCRIPT);
}

export function consentForm(lang: Lang, labels: string[], handle: string, scopes: string[], info: string, error = '', dot = labels[0]): string {
  const text = PAGE_TEXT[lang];
  const one = labels.length === 1;
  const [before, after] = text.approveAs;
  const approve = one ? `${before}<b>${esc(labels[0])}</b>${after}` : text.approveSelected;
  const choice = one ? `<input type="hidden" name="dot" value="${esc(labels[0])}"><p class="only">${esc(labels[0])}</p>`
    : `<select id="dot" name="dot" aria-describedby="dot-help">` +
      labels.map((label) => `<option${label === dot ? ' selected' : ''}>${esc(label)}</option>`).join('') + `</select>`;
  return (
    `<h1>${text.heading}</h1>` +
    (error ? `<p class="callout" role="alert">${esc(error)}</p>` : '') + info +
    `<form method="post">${hiddenFields(handle, scopes)}` +
    // The hint is static copy: no label name is interpolated, so a free label is never implied.
    `<div class="field"><${one ? 'p' : 'label for="dot"'} class="title"><span class="step" aria-hidden="true">1</span>${text.dotChoose}</${one ? 'p' : 'label'}>` +
    `<p id="dot-help" class="hint">${text.dotHelp} ${one ? text.dotHelpOne : text.dotHelpMany}</p>` +
    `${choice}</div>` +
    `<div class="field"><label class="title" for="passphrase"><span class="step" aria-hidden="true">2</span>${text.passphrase}</label>` +
    `<input type="password" id="passphrase" name="passphrase" autocomplete="current-password" autocapitalize="off" spellcheck="false" enterkeyhint="go" required></div>` +
    // Approve comes first, so Enter submits it and the required password stops an empty one. Deny skips validation.
    `<div class="actions"><button class="primary" name="decision" value="approve">${approve}</button>` +
    `<button name="decision" value="deny" formnovalidate>${text.deny}</button></div></form>`
  );
}
