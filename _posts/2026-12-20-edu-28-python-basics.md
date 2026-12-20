---
title: "Python 기초: 개발 환경, 자료형, 함수, 클래스, 모듈"
description: venv와 pip, 기본 자료형과 컬렉션, 제어문, 함수, 클래스, 모듈·패키지, 예외 처리, 파일과 JSON까지 인프라 자동화에 필요한 만큼
series: centum-edu
part: 8
order: 29
date: 2026-12-20 12:29:00 +0900
tags: [Python, venv, 함수, 클래스, 예외처리]
---

Python은 9월 30일에 시작했다. 같은 날 `0101_Python_설치 및 개발환경 구축`, `0103_Python_Foundational.pdf`, `함수_클래스_모듈.pdf`, `Python_BASIC.zip`이 한꺼번에 들어왔다. 이후 PyMySQL, Lambda, boto3로 이어지는 자동화의 바탕이다. 이 글은 그 뒤 글들을 읽는 데 필요한 만큼만 정리한다. 언어 전체는 공식 튜토리얼이 가장 정확하다.

## 개발 환경: venv와 pip

프로젝트마다 필요한 패키지 버전이 다르다. 시스템 Python에 전부 설치하면 서로 충돌한다. **가상 환경(venv)**은 프로젝트별로 독립된 패키지 공간을 만든다.

```bash
python3 --version
python3 -m venv .venv                 # 가상 환경 생성
source .venv/bin/activate             # 활성화 (Windows: .venv\Scripts\activate)
pip install requests boto3 pymysql
pip freeze > requirements.txt         # 설치된 버전 기록
pip install -r requirements.txt       # 같은 환경 재현
deactivate
```

- `.venv/`는 `.gitignore`에 넣는다. 공유하는 건 `requirements.txt`다.
- `requirements.txt`에 버전을 고정(`boto3==1.x.y`)하면 환경마다 다른 버전이 설치되는 문제가 줄어든다. 이는 Dockerfile과 Lambda 배포 패키지에서도 같은 이유로 중요하다.
- 비밀 값은 코드에 쓰지 않고 환경 변수(`os.environ`)나 비밀 저장소에서 읽는다.

## 자료형과 컬렉션

```python
name = "centum"          # str
count = 3                # int
ratio = 0.75             # float
active = True            # bool
nothing = None           # 값 없음

servers = ["web1", "web2", "db1"]          # list: 순서 있음, 수정 가능
point = (37.5, 127.0)                      # tuple: 수정 불가
roles = {"web", "app", "db"}               # set: 중복 없음
config = {"host": "10.0.0.5", "port": 3306}   # dict: 키-값
```

```python
servers.append("cache1")
servers[0]                    # 'web1'
servers[-1]                   # 마지막 요소
servers[1:3]                  # 슬라이싱

config["port"]                # 3306 (없으면 KeyError)
config.get("user", "admin")   # 없으면 기본값
for key, value in config.items():
    print(key, value)

f"{name} 서버 {count}대"       # f-string 포매팅
```

변경 가능한(mutable) 객체는 함수에 넘기면 원본이 바뀐다. 리스트와 딕셔너리가 그렇다. 기본값에 가변 객체를 쓰는 것(`def f(items=[])`)은 대표적인 함정이다. 호출 사이에 같은 리스트를 공유한다.

## 제어문과 컴프리헨션

```python
if status == 200:
    print("ok")
elif status >= 500:
    print("server error")
else:
    print("other")

for s in servers:
    print(s)

for i, s in enumerate(servers, start=1):
    print(i, s)

while retries < 3:
    retries += 1

# 컴프리헨션: 변환·필터를 한 줄로
upper = [s.upper() for s in servers]
web_only = [s for s in servers if s.startswith("web")]
by_name = {s: len(s) for s in servers}
```

들여쓰기가 문법이다. 탭과 공백을 섞지 않고 공백 4칸을 쓴다.

## 함수

```python
def check_port(host: str, port: int = 80, timeout: float = 2.0) -> bool:
    """호스트의 포트가 열려 있는지 확인한다."""
    import socket
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return True
    except OSError:
        return False

check_port("10.0.0.5", 3306)
check_port(host="10.0.0.5", port=3306, timeout=1)    # 키워드 인자

def summarize(*names, **options):      # 가변 인자
    return len(names), options
```

- 타입 힌트(`host: str`, `-> bool`)는 실행에는 영향이 없지만 편집기 보조와 문서 역할을 한다.
- 함수는 값을 반환한다. 반환값을 명시하지 않으면 `None`이다.
- 함수 안에서 전역 변수를 바꾸는 코드는 피하고 인자로 받고 값으로 돌려준다.

## 클래스

```python
class Server:
    def __init__(self, name: str, host: str):
        self.name = name
        self.host = host
        self._status = "unknown"

    def check(self) -> bool:
        ok = check_port(self.host, 22)
        self._status = "up" if ok else "down"
        return ok

    def __repr__(self) -> str:
        return f"Server({self.name!r}, {self.host!r}, {self._status})"


class DbServer(Server):                 # 상속
    def __init__(self, name, host, port=3306):
        super().__init__(name, host)
        self.port = port

    def check(self) -> bool:             # 재정의
        return check_port(self.host, self.port)
```

클래스는 데이터(속성)와 그 데이터를 다루는 동작(메서드)을 묶는다. `self`는 객체 자신이고, `_status`처럼 밑줄로 시작하면 "내부용"이라는 관례다. 간단한 데이터 묶음이라면 `dataclasses.dataclass`가 보일러플레이트를 줄여 준다.

## 모듈과 패키지

파일 하나가 모듈이고, `__init__.py`가 있는 디렉터리가 패키지다.

```text
automation/
├── __init__.py
├── aws_helpers.py       # 모듈
├── db.py
└── main.py
```

```python
# main.py
from automation.aws_helpers import list_instances
import automation.db as db
```

- 표준 라이브러리(`os`, `json`, `datetime`, `pathlib`, `subprocess`, `logging`)만으로도 많은 일이 된다.
- 파일 맨 아래의 `if __name__ == "__main__":`는 이 파일을 직접 실행할 때만 돌 코드를 구분한다. 모듈로 import할 때는 실행되지 않는다.
- Lambda의 `lambda_function.py`처럼 파일 하나에 함수 하나로 시작해서, 커지면 모듈로 나눈다. 12월 수업 자료의 `alarms.py`, `common.py`, `metrics.py`, `report.py`처럼 역할별로 파일을 나눈 형태가 그 예다.

## 예외 처리

```python
import logging
logger = logging.getLogger(__name__)

def read_config(path: str) -> dict:
    import json
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        logger.error("설정 파일이 없다: %s", path)
        raise
    except json.JSONDecodeError as e:
        raise ValueError(f"설정 파일 형식 오류: {path}") from e
    finally:
        logger.debug("read_config 종료")
```

- 예상할 수 있는 예외만 잡는다. `except Exception: pass`는 오류를 숨겨서 나중에 원인을 찾기 어렵게 만든다.
- `with` 문은 파일, DB 연결처럼 닫아야 하는 자원을 자동으로 정리한다. 다음 글의 DB 연결에서도 쓴다.
- 오류 메시지에 비밀 값(비밀번호, 토큰)을 넣지 않는다. 로그는 오래 남는다.

## 파일과 JSON

```python
import json
from pathlib import Path

data = {"servers": ["web1", "web2"], "env": "dev"}
Path("config.json").write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")

loaded = json.loads(Path("config.json").read_text(encoding="utf-8"))
```

JSON은 AWS API 응답, IAM 정책, Lambda 이벤트에서 계속 만난다. `dict`와 `list`로 바로 다룰 수 있다는 점이 Python이 자동화에 많이 쓰이는 이유다.

## 로깅

```python
import logging
logging.basicConfig(level=logging.INFO,
                    format="%(asctime)s %(levelname)s %(name)s %(message)s")
logging.info("시작")
```

`print` 대신 `logging`을 쓰면 수준(INFO, ERROR)으로 거르고 형식을 통일할 수 있다. Lambda에서는 이 출력이 CloudWatch Logs로 들어가 Logs Insights로 검색된다(Part 9).

## 자주 하는 실수

- 가상 환경을 활성화하지 않고 `pip install`해서 시스템 패키지를 건드림.
- 가변 객체를 함수 기본값으로 사용.
- `==`와 `is` 혼동(값 비교는 `==`, `None` 비교는 `is None`).
- 들여쓰기에 탭과 공백 혼용.
- 파일을 열고 닫지 않아 자원이 새는 경우 → `with`.
- 모든 예외를 삼키는 `except:`.

## 정리

- venv로 환경을 분리하고 `requirements.txt`로 재현한다.
- list, dict, set과 컴프리헨션, 함수·클래스·모듈, 예외 처리와 로깅이 자동화 코드의 기본 어휘다.
- 다음 글은 이 기초 위에 PyMySQL, boto3, FastAPI를 올린다.

## 참고 자료

- [The Python Tutorial](https://docs.python.org/3/tutorial/index.html)
- [Virtual Environments and Packages](https://docs.python.org/3/tutorial/venv.html) / [venv](https://docs.python.org/3/library/venv.html)
- [The Python Standard Library](https://docs.python.org/3/library/index.html)
- 수업 자료: `0101_Python_설치 및 개발환경 구축.docx.pdf`, `0103_Python_Foundational.pdf`, `함수_클래스_모듈.pdf`, `Python_BASIC.zip`, `Python.pdf`, `Python_Cloud_Automation_Detailed_Study_Guide_2026.pdf`
