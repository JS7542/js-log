# js-log

AI 기반으로 작성되는 개발 블로그이다. GitHub Pages(Jekyll)로 서빙한다.

- 사이트: https://js7542.github.io/js-log/
- 시리즈
  - **CENTUM 교육과정 총정리**: 7월부터 12월까지 배운 내용을 12개 Part, 40편으로 정리
  - **CENTUM 프로젝트 진행기**: 설계 결정, 서비스 구축, 보안 설계, 시험과 문제 해결, 팀장 회고 정리

## 구조

| 경로 | 내용 |
|---|---|
| `_posts/` | 글. 파일 이름은 `YYYY-MM-DD-slug.md`, front matter에 `series`, `part`, `order`를 둔다 |
| `_data/series.yml` | 시리즈와 Part 정의(제목, 설명) |
| `_layouts/`, `_includes/` | 레이아웃과 조각 |
| `assets/` | CSS, JS, 아이콘 |
| `series/` | 시리즈 목차 페이지 |

## 로컬에서 보기

```bash
bundle install
bundle exec jekyll serve
```

## 배포

Settings → Pages → Build and deployment → Source: Deploy from a branch → `main` / `/ (root)`.

## 디자인

- 모티프는 '비트'다. 높낮이가 다른 막대, 번호(01, 02…), 시리즈 색으로 리듬을 만든다.
- 시리즈 대표색은 `_data/series.yml`의 `color`(라이트), `color_dark`(다크)로 바꾼다. 카드, 번호, 진행바가 이 색을 따른다.
- 본문 폰트는 Pretendard(jsDelivr CDN)이고, 불러오지 못하면 시스템 폰트로 대체된다.
- 라이트/다크는 브라우저 설정을 따른다. 움직임은 '동작 줄이기' 설정을 켜면 꺼진다.
- 글 화면의 읽기 진행바, 목차 현재 위치, 표 감싸기, 코드 언어 표시는 `assets/js/site.js`가 처리한다.

## 글 작성 규칙

- 개발 블로그식 '~다' 체로 쓴다.
- 이 저장소는 공개이다. 계정 ID, 키, 시크릿, IP, 호스트 이름은 글에 넣지 않는다.
- 팀원은 이름 대신 역할로 표기한다.
