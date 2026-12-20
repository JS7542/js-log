/* js-log 공통 스크립트: 목차 생성, 코드 복사 버튼, Mermaid 다이어그램 */
(function () {
  'use strict';

  var content = document.querySelector('.post-content');

  // 1) 제목에 한글 친화적인 id 를 달고 목차(h2/h3)를 만든다.
  function slugify(text, used) {
    var base = text.trim().toLowerCase()
      .replace(/[^\p{L}\p{N}\s-]/gu, '')
      .replace(/\s+/g, '-') || 'section';
    var slug = base, n = 2;
    while (used[slug]) { slug = base + '-' + n++; }
    used[slug] = true;
    return slug;
  }

  if (content) {
    var used = {};
    var heads = content.querySelectorAll('h2, h3');
    heads.forEach(function (h) { h.id = slugify(h.textContent, used); });

    var toc = document.getElementById('toc');
    var list = document.getElementById('toc-list');
    if (toc && list && heads.length >= 3) {
      var currentLi = null;
      heads.forEach(function (h) {
        var a = document.createElement('a');
        a.href = '#' + h.id;
        a.textContent = h.textContent;
        var li = document.createElement('li');
        li.appendChild(a);
        if (h.tagName === 'H2') {
          list.appendChild(li);
          currentLi = li;
        } else if (currentLi) {
          var sub = currentLi.querySelector('ol');
          if (!sub) { sub = document.createElement('ol'); currentLi.appendChild(sub); }
          sub.appendChild(li);
        } else {
          list.appendChild(li);
        }
      });
      toc.hidden = false;
      if (window.matchMedia('(min-width: 720px)').matches) { toc.open = true; }
    }

    // 2) 코드 블록 복사 버튼
    content.querySelectorAll('div.highlighter-rouge').forEach(function (box) {
      if (box.classList.contains('language-mermaid')) { return; }
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'copy-btn';
      btn.textContent = '복사';
      btn.addEventListener('click', function () {
        var code = box.querySelector('pre');
        if (!code || !navigator.clipboard) { return; }
        navigator.clipboard.writeText(code.innerText).then(function () {
          btn.textContent = '복사됨';
          setTimeout(function () { btn.textContent = '복사'; }, 1400);
        });
      });
      box.appendChild(btn);
    });

    // 3) Mermaid 다이어그램 (```mermaid 코드 블록이 있을 때만 CDN 에서 불러온다)
    var blocks = content.querySelectorAll('div.language-mermaid, pre > code.language-mermaid');
    if (blocks.length) {
      var dark = window.matchMedia('(prefers-color-scheme: dark)').matches;
      var script = document.createElement('script');
      script.type = 'module';
      script.textContent =
        "import mermaid from 'https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.esm.min.mjs';" +
        "const nodes = [];" +
        "document.querySelectorAll('.post-content div.language-mermaid, .post-content pre > code.language-mermaid').forEach(function (el) {" +
        "  const box = el.tagName === 'CODE' ? el.parentElement : el;" +
        "  const div = document.createElement('div'); div.className = 'mermaid';" +
        "  div.textContent = box.textContent; box.replaceWith(div); nodes.push(div); });" +
        "mermaid.initialize({ startOnLoad: false, theme: '" + (dark ? 'dark' : 'neutral') + "', securityLevel: 'strict' });" +
        "mermaid.run({ nodes: nodes });";
      document.body.appendChild(script);
    }
  }
})();
