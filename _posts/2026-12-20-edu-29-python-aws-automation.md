---
title: "Python으로 DB와 AWS 다루기: PyMySQL, boto3, FastAPI"
description: PyMySQL로 안전하게 쿼리하기, boto3로 EC2·S3 자동화, 페이지네이션, FastAPI로 간단한 API와 헬스 체크 만들기
series: centum-edu
part: 8
order: 30
date: 2026-12-20 12:30:00 +0900
tags: [Python, PyMySQL, boto3, FastAPI, 자동화]
---

Python 기초 다음은 실제 시스템에 붙이는 단계였다. 10월 2일 `PyMySQL_라이브러리.pdf`, 10월 6일 S3 버킷 관리 실습(`s3_bucket_manager.html`, `ian-ex-s3-bucket.zip`), 10월 14일 `fastapi.pdf`, 11월 3일 `S3_Bucket_Action.pdf`와 `aws_cli_s3_bucket.txt` 순서로 자료가 나왔다. FastAPI는 7월 말 `fastAPI구성.txt`에 이미 구성 방법이 나오고 Nginx 게시판 실습의 백엔드로도 쓰였던 터라, 여기서는 PyMySQL, boto3, FastAPI 세 도구를 한 흐름으로 묶어 본다.

## PyMySQL: DB 접속

```python
import os
import pymysql
from pymysql.cursors import DictCursor

def get_conn():
    return pymysql.connect(
        host=os.environ["DB_HOST"],
        port=int(os.environ.get("DB_PORT", "3306")),
        user=os.environ["DB_USER"],
        password=os.environ["DB_PASSWORD"],     # 환경 변수나 비밀 저장소에서
        database=os.environ["DB_NAME"],
        charset="utf8mb4",
        cursorclass=DictCursor,                  # 결과를 dict로
        connect_timeout=5,
    )

def add_post(member_id: int, title: str, body: str) -> int:
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute(
                "INSERT INTO post (member_id, title, body) VALUES (%s, %s, %s)",
                (member_id, title, body),        # 파라미터 바인딩
            )
            new_id = cur.lastrowid
        conn.commit()
        return new_id
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()

def list_posts(limit: int = 10):
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute("SELECT id, title, created_at FROM post ORDER BY id DESC LIMIT %s", (limit,))
            return cur.fetchall()
    finally:
        conn.close()
```

지킬 규칙은 네 가지다.

첫째, 값은 항상 `%s`와 튜플로 넘긴다. 문자열 포매팅(`f"... '{title}'"`)으로 SQL을 만들면 SQL 인젝션이 된다(Part 3). 테이블이나 컬럼 이름은 바인딩이 안 되니까 코드에서 고정한 값만 쓴다. 둘째, 쓰기 뒤에는 `commit()`을 호출한다. PyMySQL은 기본이 autocommit 꺼짐이라 `commit()`을 빼먹으면 변경이 사라지고, 실패하면 `rollback()`을 한다. 셋째, 연결은 반드시 닫는다. 안 닫으면 DB의 연결 수 제한(`max_connections`)에 걸린다. 서버 앱이라면 연결 풀이나 요청 단위 연결을 쓴다. 넷째, 접속 정보는 코드에 쓰지 않고 환경 변수나 Secrets Manager에서 읽는다.

Lambda에서 DB에 접속할 때는 연결을 핸들러 밖(모듈 전역)에서 만들어 재사용할 수 있다. 다만 동시 실행이 많아지면 DB 연결이 폭증하므로 RDS Proxy 같은 중간 계층을 고려한다.

```python
def get_post_by_id(post_id: int):
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute("SELECT id, title, body, created_at FROM post WHERE id = %s", (post_id,))
            return cur.fetchone()
    finally:
        conn.close()
```

## boto3: AWS를 코드로

boto3는 AWS의 Python SDK다. 자격 증명은 코드에 쓰지 않는다. boto3는 환경 변수, 공유 설정 파일(`~/.aws`), EC2·Lambda의 역할 순서로 자격 증명을 알아서 찾는다. 서버에서 돌리면 인스턴스 역할을, Lambda에서 돌리면 실행 역할을 쓰게 된다.

```python
import boto3

ec2 = boto3.client("ec2", region_name="ap-northeast-2")

# 실행 중인 인스턴스 목록 (페이지네이션 사용)
paginator = ec2.get_paginator("describe_instances")
pages = paginator.paginate(
    Filters=[{"Name": "instance-state-name", "Values": ["running"]}]
)
for page in pages:
    for reservation in page["Reservations"]:
        for inst in reservation["Instances"]:
            tags = {t["Key"]: t["Value"] for t in inst.get("Tags", [])}
            print(inst["InstanceId"], inst["InstanceType"], tags.get("Name", "-"))
```

client는 API 호출과 1:1로 대응하는 낮은 수준의 인터페이스이고, resource는 객체지향형 인터페이스다. 새 코드는 client 쪽이 문서와 예제가 많아서 쓰기 편하다. 목록 API는 한 번에 일부만 돌려주므로 paginator로 끝까지 돌아야 한다. 첫 페이지만 보고 "인스턴스가 이것뿐"이라고 판단하는 실수를 막아 준다. 태그는 `[{"Key":..., "Value":...}]` 형태로 오기 때문에 dict로 바꿔서 쓰면 편하다.

### 자주 쓰는 자동화: 태그 없는 리소스 점검

```python
def untagged_instances(required_tag: str = "Owner"):
    ec2 = boto3.client("ec2")
    result = []
    for page in ec2.get_paginator("describe_instances").paginate():
        for r in page["Reservations"]:
            for i in r["Instances"]:
                keys = {t["Key"] for t in i.get("Tags", [])}
                if required_tag not in keys:
                    result.append(i["InstanceId"])
    return result
```

10월 2일 자료 `10 리소스 점검-...txt`가 이런 리소스 점검 실습이었다. 비용 정리(FinOps)와 보안 점검에서도 같은 방식이 쓰인다.

### S3

```python
s3 = boto3.client("s3")

s3.upload_file("report.csv", "my-bucket", "reports/2026-12/report.csv",
               ExtraArgs={"ServerSideEncryption": "AES256"})

for page in s3.get_paginator("list_objects_v2").paginate(Bucket="my-bucket", Prefix="reports/"):
    for obj in page.get("Contents", []):
        print(obj["Key"], obj["Size"])

# 비공개 객체를 15분만 다운로드할 수 있는 URL
url = s3.generate_presigned_url(
    "get_object",
    Params={"Bucket": "my-bucket", "Key": "reports/2026-12/report.csv"},
    ExpiresIn=900,
)
```

버킷을 공개하지 않고 파일을 공유하려면 presigned URL이 정석이다. 만료 시간이 지나면 URL이 무효가 되고, URL을 만든 주체의 권한 범위를 넘을 수도 없다.

### 오류 처리

```python
from botocore.exceptions import ClientError

try:
    s3.head_object(Bucket="my-bucket", Key="missing.txt")
except ClientError as e:
    code = e.response["Error"]["Code"]
    if code in ("404", "NoSuchKey", "NotFound"):
        print("객체 없음")
    elif code in ("403", "AccessDenied"):
        print("권한 없음: 역할의 정책을 확인")
    else:
        raise
```

`AccessDenied`가 나오면 코드가 아니라 IAM 정책부터 본다(Part 10). 재시도해 볼 만한 일시적 오류는 boto3가 기본으로 몇 번 재시도한다.

## FastAPI: 간단한 API

FastAPI는 타입 힌트로 요청을 검증하고 문서까지 자동으로 만들어 주는 웹 프레임워크다. 실행은 ASGI 서버인 uvicorn이 맡는다.

```python
# main.py
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

app = FastAPI(title="board-api")

class PostIn(BaseModel):
    member_id: int
    title: str = Field(min_length=1, max_length=200)
    body: str = ""

@app.get("/health")
def health():
    return {"status": "ok"}

@app.get("/posts")
def posts(limit: int = 10):
    return list_posts(limit=min(limit, 100))      # 상한을 둬서 과도한 조회를 막음

@app.post("/posts", status_code=201)
def create_post(post: PostIn):
    post_id = add_post(post.member_id, post.title, post.body)
    return {"id": post_id}

@app.get("/posts/{post_id}")
def get_post(post_id: int):
    rows = get_post_by_id(post_id)
    if not rows:
        raise HTTPException(status_code=404, detail="post not found")
    return rows
```

```bash
pip install fastapi uvicorn pymysql
uvicorn main:app --host 0.0.0.0 --port 8000
# 자동 문서: http://localhost:8000/docs
curl -s localhost:8000/health
curl -s -X POST localhost:8000/posts -H 'Content-Type: application/json' \
  -d '{"member_id":1,"title":"첫 글","body":"hello"}'
```

`PostIn`처럼 Pydantic 모델을 요청 본문으로 선언하면 타입과 길이 검증이 자동으로 되고, 맞지 않으면 422 응답이 나간다. `/health`는 Kubernetes 프로브, ALB 헬스 체크, Docker `HEALTHCHECK`가 호출하는 주소다. 앞에서 정리한 Nginx 설정과도 이어지는데, Nginx가 `/api/`를 uvicorn으로 프록시하고 컨테이너에서는 Dockerfile의 `CMD ["uvicorn", ...]`로 실행한다.

### 운영에서 챙길 것

입력 검증은 모델로, 인증·권한은 의존성(`Depends`)으로 나눠 둔다. DB 연결은 위 예시처럼 요청마다 만들고 닫거나 풀을 쓴다. 오류 응답에 내부 예외 메시지나 SQL을 그대로 내보내지 않는다. 접속 로그와 요청 ID를 남겨서 문제를 추적할 수 있게 하고(Part 9), `/docs` 같은 자동 문서는 운영 환경에서 막거나 인증 뒤에 둔다.

## 걸리기 쉬운 곳

`execute`에 f-string으로 값을 넣으면 SQL 인젝션이 되고, `commit()`을 빼면 INSERT가 저장되지 않는다. 연결을 닫지 않으면 `Too many connections`를 만난다. `describe_instances`를 paginator 없이 한 번만 호출하는 것도 흔하다. 코드에 액세스 키를 넣어 Git에 올리지 말고 역할이나 환경 변수를 쓴다. FastAPI에서는 오래 걸리는 동기 작업을 `async def` 안에서 실행하면 서버 전체가 막힌다.

## 다음은 Lambda

PyMySQL은 파라미터 바인딩, `commit/rollback`, 연결 종료 세 가지만 지키면 된다. boto3는 자격 증명을 코드에 쓰지 않고, 목록은 paginator로 끝까지 읽고, 권한 오류는 IAM에서 푼다. FastAPI는 모델로 입력을 검증하고 `/health`를 둔다. 이 코드를 서버 없이 실행하는 방법이 다음 글의 Lambda다.

## 참고 자료

- [PyMySQL documentation](https://pymysql.readthedocs.io/en/latest/user/examples.html)
- [Boto3 Quickstart](https://docs.aws.amazon.com/boto3/latest/guide/quickstart.html) / [Configuration (credentials)](https://docs.aws.amazon.com/boto3/latest/guide/configuration.html) / [Paginators](https://docs.aws.amazon.com/boto3/latest/guide/paginators.html)
- [FastAPI - Request Body](https://fastapi.tiangolo.com/tutorial/body/) / [Dependencies](https://fastapi.tiangolo.com/tutorial/dependencies/)
- 수업 자료: `PyMySQL_라이브러리.pdf`, `fastapi.pdf`, `fastAPI구성.txt`, `s3_bucket_manager.html`, `ian-ex-s3-bucket.zip`, `10 리소스 점검-2026-01-11-5.txt`, `S3_Bucket_Action.pdf`, `aws_cli_s3_bucket.txt`
