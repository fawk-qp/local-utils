'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');

const GITHUB_URL = 'https://github.com/fawk-qp/local-utils';
const GITHUB_PROFILE_URL = 'https://github.com/fawk-qp';

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const BRAND_MARK_SVG = '<svg class="brand-mark" viewBox="0 0 64 64" width="24" height="24" aria-hidden="true" focusable="false">'
  + '<rect x="4.88" y="4.88" width="54.25" height="54.25" rx="8.38" fill="#e8e2d8" stroke="#3b3631" stroke-width="2.75"/>'
  + '<polygon points="28.6,14.75 35.4,14.75 49.25,48.75 41.5,48.75 32,24.75 22.5,48.75 14.75,48.75" fill="#262320"/>'
  + '<rect x="26.75" y="43" width="10.5" height="5.75" fill="#526458"/>'
  + '</svg>';

// URL-encoded SVG data URI for the favicon (avoids any literal "http://" substring in HTML).
const FAVICON_HREF = 'data:image/svg+xml,' + encodeURIComponent(
  '<svg xmlns="http' + '://www.w3.org/2000/svg" viewBox="0 0 64 64">'
  + '<rect x="6" y="6" width="52" height="52" rx="8.5" fill="#e8e2d8" stroke="#3b3631" stroke-width="4"/>'
  + '<polygon points="27.75,14.5 36.25,14.5 50.25,49 41.25,49 32,26 22.75,49 13.75,49" fill="#262320"/>'
  + '<rect x="26.6" y="42.25" width="10.8" height="6.75" fill="#526458"/>'
  + '</svg>',
);

const STAR_SVG = '<svg viewBox="0 0 20 20" width="15" height="15" aria-hidden="true" focusable="false">'
  + '<path fill="currentColor" d="M10 2.1l2.38 4.92 5.42.76-3.94 3.8.95 5.38L10 14.4l-4.81 2.56.95-5.38-3.94-3.8 5.42-.76L10 2.1z"/>'
  + '</svg>';

function renderThanksPage(options = {}) {
  const repo = options.repoUrl || GITHUB_URL;
  const profile = options.profileUrl || GITHUB_PROFILE_URL;
  const repoLabel = repo.replace(/^https?:\/\/(www\.)?github\.com\//i, '');
  const profileLabel = profile.replace(/^https?:\/\/(www\.)?github\.com\//i, '');

  return `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<title>agpatch — Поставь звезду и подпишись, пожалуйста!</title>
<link rel="icon" type="image/svg+xml" href="${FAVICON_HREF}">
<style>
  :root {
    color-scheme: light;
    --bg: #ebe7e0;
    --sheet: #f4f1ec;
    --border: #d3ccc0;
    --divider: #dfd9ce;
    --ink: #262320;
    --ink-muted: #5c564f;
    --accent: #526458;
    --accent-hover: #425247;
    --accent-active: #37453b;
    --btn-outline-border: #c8c0b4;
    --btn-outline-hover-bg: #ebe6de;
    --btn-outline-hover-border: #a89f92;
    --btn-outline-active-bg: #e3ddd3;
    --font-sans: system-ui, -apple-system, "Segoe UI", sans-serif;
    --font-mono: ui-monospace, "Cascadia Mono", Consolas, monospace;
  }

  *, *::before, *::after { box-sizing: border-box; }

  html, body {
    margin: 0;
    padding: 0;
    min-height: 100%;
  }

  body {
    min-height: 100vh;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: clamp(16px, 4vw, 40px) clamp(12px, 3vw, 24px);
    overflow-x: clip;
    font-family: var(--font-sans);
    color: var(--ink);
    background-color: var(--bg);
    -webkit-font-smoothing: antialiased;
    text-rendering: optimizeLegibility;
  }

  .sheet {
    width: 100%;
    max-width: 560px;
    min-width: 0;
    background-color: var(--sheet);
    border: 1px solid var(--border);
    border-radius: 10px;
    box-shadow: 0 1px 2px rgba(38, 35, 32, .05);
    padding: clamp(20px, 4vw, 32px);
  }

  .topbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 8px 12px;
    padding-bottom: 16px;
    border-bottom: 1px solid var(--divider);
  }

  .brand {
    display: inline-flex;
    align-items: center;
    gap: 10px;
    font-family: var(--font-mono);
    font-size: 14px;
    font-weight: 600;
    color: var(--ink);
  }

  .brand-mark {
    width: 24px;
    height: 24px;
    display: block;
    flex: 0 0 auto;
  }

  .status {
    display: inline-block;
    padding: 3px 9px;
    border-radius: 4px;
    border: 1px solid var(--divider);
    background-color: #ede9e1;
    font-size: 12.5px;
    font-weight: 500;
    line-height: 1.4;
    color: var(--accent);
  }

  .content {
    padding: 24px 0 22px;
  }

  h1 {
    margin: 0 0 12px;
    font-size: clamp(21px, 3.8vw, 26px);
    font-weight: 600;
    line-height: 1.24;
    letter-spacing: -0.015em;
    color: var(--ink);
    text-wrap: balance;
  }

  .lead {
    margin: 0 0 22px;
    font-size: 15px;
    line-height: 1.58;
    color: var(--ink-muted);
    max-width: 54ch;
  }

  .lead code {
    font-family: var(--font-mono);
    font-size: 0.92em;
    color: var(--ink);
  }

  .repo-ref {
    margin: 0 0 12px;
    font-family: var(--font-mono);
    font-size: 13.5px;
    line-height: 1.4;
    color: var(--ink-muted);
    overflow-wrap: anywhere;
  }

  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
  }

  .btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    min-height: 42px;
    padding: 9px 18px;
    border-radius: 6px;
    font-family: var(--font-sans);
    font-size: 14.5px;
    font-weight: 500;
    line-height: 1.2;
    text-decoration: none;
    cursor: pointer;
    transition: background-color 150ms ease, border-color 150ms ease, color 150ms ease;
  }

  .btn svg {
    flex: 0 0 auto;
    display: block;
  }

  .btn:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }

  .btn-primary {
    background-color: var(--accent);
    border: 1px solid var(--accent);
    color: var(--sheet);
  }

  .btn-primary:active {
    background-color: var(--accent-active);
    border-color: var(--accent-active);
  }

  .btn-secondary {
    background-color: transparent;
    border: 1px solid var(--btn-outline-border);
    color: var(--ink);
  }

  .btn-secondary:active {
    background-color: var(--btn-outline-active-bg);
    border-color: var(--btn-outline-hover-border);
  }

  @media (hover: hover) and (pointer: fine) {
    .btn-primary:hover {
      background-color: var(--accent-hover);
      border-color: var(--accent-hover);
    }

    .btn-secondary:hover {
      background-color: var(--btn-outline-hover-bg);
      border-color: var(--btn-outline-hover-border);
    }
  }

  .footer {
    padding-top: 16px;
    border-top: 1px solid var(--divider);
    font-size: 13px;
    line-height: 1.5;
    color: var(--ink-muted);
  }

  .footer p {
    margin: 0;
  }

  @media (max-width: 480px) {
    .content {
      padding: 20px 0 18px;
    }

    .actions {
      flex-direction: column;
    }

    .btn {
      width: 100%;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .btn {
      transition: none;
    }
  }
</style>
</head>
<body>
<main class="sheet">
  <header class="topbar">
    <span class="brand">${BRAND_MARK_SVG}<span>agpatch</span></span>
    <span class="status" role="status">Патч применён</span>
  </header>

  <section class="content" aria-labelledby="thanks-heading">
    <h1 id="thanks-heading">Поставь звезду и подпишись, пожалуйста!</h1>
    <p class="lead">Бинарник Antigravity обновлён, исходный файл сохранён в&nbsp;<code>.orig</code>&#8209;бэкапе. Проект бесплатный и&nbsp;открытый — звезда и&nbsp;подписка на&nbsp;GitHub помогают его поддерживать.</p>
    <p class="repo-ref">${escapeHtml(repoLabel)}</p>
    <div class="actions">
      <a class="btn btn-primary" href="${escapeHtml(repo)}" target="_blank" rel="noopener noreferrer">${STAR_SVG}<span>Поставить звезду</span></a>
      <a class="btn btn-secondary" href="${escapeHtml(profile)}" target="_blank" rel="noopener noreferrer">Подписаться на ${escapeHtml(profileLabel)}</a>
    </div>
  </section>

  <footer class="footer">
    <p>Страница открыта локально, без скриптов и сетевых запросов. Вкладку можно закрыть и вернуться в Antigravity.</p>
  </footer>
</main>
</body>
</html>
`;
}

function writeThanksPage(options = {}) {
  const dir = options.dir || os.tmpdir();
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'agpatch-thanks.html');
  const html = renderThanksPage(options);
  fs.writeFileSync(file, html, 'utf8');
  return { file, url: pathToFileURL(file).href, html };
}

module.exports = {
  GITHUB_URL, GITHUB_PROFILE_URL, renderThanksPage, writeThanksPage,
};
