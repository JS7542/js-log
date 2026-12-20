/* js-log 공통 스크립트: 목차(스크롤 위치 표시), 읽기 진행바, 코드 복사 버튼, 맨 위로 버튼, Mermaid 다이어그램 */
(function () {
  'use strict';

  var doc = document;
  var content = doc.querySelector('.post-content');
  var HEADER_OFFSET = 84;
  var ticking = false;
  var heads = [];
  var tocLinks = [];
  var activeLink = null;

  // 제목에 한글 친화적인 id 를 달기 위한 슬러그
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
    // 1) 제목 id, 목차(h2/h3)
    var used = {};
    heads = Array.prototype.slice.call(content.querySelectorAll('h2, h3'));
    heads.forEach(function (h) { h.id = slugify(h.textContent, used); });

    var toc = doc.getElementById('toc');
    var list = doc.getElementById('toc-list');
    if (toc && list && heads.length >= 3) {
      var currentLi = null;
      heads.forEach(function (h) {
        var a = doc.createElement('a');
        a.href = '#' + h.id;
        a.textContent = h.textContent;
        tocLinks.push({ link: a, head: h });
        var li = doc.createElement('li');
        li.appendChild(a);
        if (h.tagName === 'H2') {
          list.appendChild(li);
          currentLi = li;
        } else if (currentLi) {
          var sub = currentLi.querySelector('ol');
          if (!sub) { sub = doc.createElement('ol'); currentLi.appendChild(sub); }
          sub.appendChild(li);
        } else {
          list.appendChild(li);
        }
      });
      toc.hidden = false;
      var wide = window.matchMedia('(min-width: 1320px)');
      var mid = window.matchMedia('(min-width: 720px)');
      var syncToc = function () { if (wide.matches || mid.matches) { toc.open = true; } };
      syncToc();
      if (wide.addEventListener) { wide.addEventListener('change', syncToc); }
    }

    // 2) 제목 옆 링크 아이콘 (목차를 만든 뒤에 붙인다)
    heads.forEach(function (h) {
      var a = doc.createElement('a');
      a.className = 'anchor';
      a.href = '#' + h.id;
      a.setAttribute('aria-label', '이 섹션 링크');
      a.textContent = '#';
      h.appendChild(a);
    });

    // 3) 표: 좁은 화면에서 가로로 밀 수 있게 감싼다
    content.querySelectorAll('table').forEach(function (t) {
      var wrap = doc.createElement('div');
      wrap.className = 'table-wrap';
      t.parentNode.insertBefore(wrap, t);
      wrap.appendChild(t);
    });

    // 4) 코드 블록: 언어 표시와 복사 버튼
    content.querySelectorAll('div.highlighter-rouge').forEach(function (box) {
      if (box.classList.contains('language-mermaid')) { return; }
      var m = /language-([\w+-]+)/.exec(box.className);
      if (m && m[1] !== 'plaintext' && m[1] !== 'text') { box.setAttribute('data-lang', m[1]); }
      var btn = doc.createElement('button');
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

    // 5) Mermaid 다이어그램 (```mermaid 코드 블록이 있을 때만 CDN 에서 불러온다)
    var blocks = content.querySelectorAll('div.language-mermaid, pre > code.language-mermaid');
    if (blocks.length) {
      var dark = window.matchMedia('(prefers-color-scheme: dark)').matches;
      var script = doc.createElement('script');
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
      doc.body.appendChild(script);
    }
  }

  // 6) 맨 위로 버튼
  var toTop = doc.createElement('button');
  toTop.type = 'button';
  toTop.className = 'to-top';
  toTop.setAttribute('aria-label', '맨 위로');
  toTop.textContent = '↑';
  toTop.addEventListener('click', function () { window.scrollTo({ top: 0 }); });
  doc.body.appendChild(toTop);

  // 7) 스크롤 반응: 읽기 진행바, 목차 현재 위치, 맨 위로 버튼
  var article = doc.querySelector('article.post');
  var bar = doc.querySelector('.read-progress');

  function update() {
    ticking = false;
    var y = window.pageYOffset || doc.documentElement.scrollTop;

    if (bar && article) {
      var rect = article.getBoundingClientRect();
      var total = rect.height - window.innerHeight;
      var p = total > 0 ? Math.min(1, Math.max(0, -rect.top / total)) : 0;
      bar.style.setProperty('--p', p.toFixed(4));
    }

    if (tocLinks.length) {
      var current = tocLinks[0];
      for (var i = 0; i < tocLinks.length; i++) {
        if (tocLinks[i].head.getBoundingClientRect().top - HEADER_OFFSET <= 0) { current = tocLinks[i]; } else { break; }
      }
      if (y < 40) { current = null; }
      var next = current ? current.link : null;
      if (next !== activeLink) {
        if (activeLink) { activeLink.classList.remove('active'); activeLink.removeAttribute('aria-current'); }
        if (next) {
          next.classList.add('active');
          next.setAttribute('aria-current', 'location');
          // 넓은 화면의 고정 목차 안에서 현재 항목이 보이게 맞춘다
          var tocBox = next.closest('.toc');
          if (tocBox && tocBox.scrollHeight > tocBox.clientHeight) {
            tocBox.scrollTop = Math.max(0, next.offsetTop - tocBox.clientHeight / 2);
          }
        }
        activeLink = next;
      }
    }

    toTop.classList.toggle('show', y > 700);
  }

  function onScroll() {
    if (!ticking) { ticking = true; window.requestAnimationFrame(update); }
  }
  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', onScroll, { passive: true });
  update();
})();
