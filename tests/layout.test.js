const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

test('Header stays frozen (sticky) on mobile without broken overflow-x-hidden ancestor', () => {
  const bodyMatch = indexHtml.match(/<body[\s\S]*?<div\s+class="([^"]+)"[\s\S]*?<header\s+class="([^"]+)"([\s\S]*?)<\/header>/);
  assert.ok(bodyMatch, 'Expected app wrapper div and <header> inside <body>');

  const [, wrapperClasses, headerClasses, headerInner] = bodyMatch;

  // overflow-x-hidden on a sticky ancestor creates a scroll container and breaks position: sticky
  assert.doesNotMatch(wrapperClasses, /\boverflow-x-hidden\b/);
  assert.match(wrapperClasses, /\boverflow-x-clip\b/);

  // Header must be sticky at top-0 and sit above z-10 content cards (while below z-30 sidebar overlay)
  assert.match(headerClasses, /\bsticky\b/);
  assert.match(headerClasses, /\btop-0\b/);
  assert.match(headerClasses, /\bz-20\b/);

  // Header must contain both the mobile hamburger menu button and page title
  assert.match(headerInner, /onclick="toggleSidebar\(\)"/);
  assert.match(headerInner, /id="pageTitle"/);
});
