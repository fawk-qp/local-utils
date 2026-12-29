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

const STAR_SVG = '<svg viewBox="0 0 24 24" width="1em" height="1em" aria-hidden="true"><path fill="currentColor" d="M12 1.8l3.1 6.5 7.1 1-5.2 5 1.3 7.1L12 18l-6.3 3.4L7 14.3l-5.2-5 7.1-1L12 1.8z"/></svg>';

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
<title>Спасибо! Поставь звезду на GitHub</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    min-height: 100vh;
    display: grid;
    place-items: center;
    padding: 32px 18px;
    font-family: "Segoe UI", system-ui, -apple-system, BlinkMacSystemFont, Roboto, Arial, sans-serif;
    color: #e6edf3;
    background:
      radial-gradient(900px 520px at 15% 0%, rgba(124, 58, 237, .38), transparent 60%),
      radial-gradient(800px 500px at 90% 100%, rgba(14, 165, 233, .26), transparent 60%),
      #05070f;
  }
  .card {
    width: min(720px, 100%);
    padding: clamp(28px, 6vw, 52px);
    text-align: center;
    background: rgba(13, 17, 23, .86);
    border: 1px solid rgba(255, 255, 255, .09);
    border-radius: 28px;
    box-shadow: 0 30px 80px rgba(0, 0, 0, .55), inset 0 1px 0 rgba(255, 255, 255, .06);
    backdrop-filter: blur(12px);
  }
  .star {
    width: 92px;
    height: 92px;
    margin: 0 auto 22px;
    display: grid;
    place-items: center;
    font-size: 52px;
    color: #fde047;
    border-radius: 26px;
    background: linear-gradient(145deg, rgba(253, 224, 71, .22), rgba(245, 158, 11, .08));
    box-shadow: 0 0 46px rgba(253, 224, 71, .28), inset 0 0 0 1px rgba(253, 224, 71, .3);
  }
  h1 {
    margin: 0 0 14px;
    font-size: clamp(26px, 5vw, 42px);
    line-height: 1.15;
    letter-spacing: -0.02em;
    background: linear-gradient(100deg, #ffffff 15%, #fde68a 60%, #fbbf24 100%);
    -webkit-background-clip: text;
    background-clip: text;
    color: transparent;
  }
  .lead {
    margin: 0 auto 30px;
    max-width: 520px;
    font-size: clamp(15px, 2.2vw, 18px);
    line-height: 1.55;
    color: #9ca3af;
  }
  .banner {
    display: flex;
    align-items: center;
    gap: 18px;
    width: 100%;
    padding: 20px 24px;
    margin: 0 0 18px;
    text-align: left;
    text-decoration: none;
    color: #fff;
    border-radius: 20px;
    background: linear-gradient(120deg, #6d28d9 0%, #4f46e5 45%, #0284c7 100%);
    box-shadow: 0 18px 40px rgba(79, 70, 229, .35), inset 0 1px 0 rgba(255, 255, 255, .22);
    transition: transform .15s ease, box-shadow .15s ease, filter .15s ease;
  }
  .banner:hover, .banner:focus-visible {
    transform: translateY(-2px);
    filter: brightness(1.07);
    box-shadow: 0 22px 50px rgba(79, 70, 229, .48), inset 0 1px 0 rgba(255, 255, 255, .26);
    outline: none;
  }
  .banner-icon {
    flex: 0 0 auto;
    width: 54px;
    height: 54px;
    display: grid;
    place-items: center;
    font-size: 28px;
    color: #fde047;
    background: rgba(255, 255, 255, .14);
    border-radius: 15px;
  }
  .banner-text { flex: 1 1 auto; min-width: 0; }
  .banner-title { display: block; font-size: 20px; font-weight: 700; overflow-wrap: anywhere; }
  .banner-sub { display: block; margin-top: 3px; font-size: 14px; color: rgba(255, 255, 255, .82); }
  .banner-arrow { flex: 0 0 auto; font-size: 28px; line-height: 1; opacity: .9; }
  .actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 12px;
    margin: 22px 0 26px;
  }
  .btn {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 11px 20px;
    font-size: 15px;
    font-weight: 600;
    text-decoration: none;
    color: #e6edf3;
    background: rgba(255, 255, 255, .06);
    border: 1px solid rgba(255, 255, 255, .14);
    border-radius: 999px;
    transition: background .15s ease, border-color .15s ease;
  }
  .btn:hover, .btn:focus-visible {
    background: rgba(255, 255, 255, .12);
    border-color: rgba(255, 255, 255, .28);
    outline: none;
  }
  .btn-primary {
    color: #111827;
    background: linear-gradient(135deg, #fde68a, #fbbf24);
    border-color: transparent;
  }
  .btn-primary:hover, .btn-primary:focus-visible { background: linear-gradient(135deg, #fef08a, #f59e0b); }
  .hint { margin: 0; font-size: 13px; line-height: 1.5; color: #6b7280; }
</style>
</head>
<body>
<main class="card">
  <div class="star" aria-hidden="true">${STAR_SVG}</div>
  <h1>Поставь звезду и подпишись, пожалуйста!</h1>
  <p class="lead">Патч применён. Проект бесплатный, и ему помогает каждая звёздочка и подписка.</p>
  <a class="banner" href="${escapeHtml(repo)}" target="_blank" rel="noopener">
    <span class="banner-icon" aria-hidden="true">${STAR_SVG}</span>
    <span class="banner-text">
      <span class="banner-title">${escapeHtml(repoLabel)}</span>
      <span class="banner-sub">Поставить звезду проекту на GitHub</span>
    </span>
    <span class="banner-arrow" aria-hidden="true">&#8594;</span>
  </a>
  <div class="actions">
    <a class="btn btn-primary" href="${escapeHtml(repo)}" target="_blank" rel="noopener">${STAR_SVG} Поставить звезду</a>
    <a class="btn" href="${escapeHtml(profile)}" target="_blank" rel="noopener">Подписаться на ${escapeHtml(profileLabel)}</a>
  </div>
  <p class="hint">Страница открыта локально. Можно закрыть вкладку и вернуться к Antigravity.</p>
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
