---
title: "EBS 볼륨 추가하고 마운트하기"
description: 볼륨 생성과 연결, 파일 시스템 생성, 재부팅 후에도 유지되는 마운트까지 전 과정
series: centum-edu
part: 1
order: 5
date: 2026-12-20 12:05:00 +0900
tags: [AWS, EBS, 마운트, fstab, 리눅스]
---

7월 말 실습 자료 이름이 `실습_인스턴스_생성과_함께_볼륨_추가.pdf`였다. 인스턴스를 만들면서 디스크를 하나 더 붙여 쓰는 실습이다. "디스크를 붙였는데 `df`에 안 보인다"는 문제가 자주 나와서 단계별로 정리해 둔다. 핵심은 **디스크를 붙이는 것(attach)과 쓸 수 있게 만드는 것(포맷+마운트)이 별개의 작업**이라는 점이다.

## EBS

EBS(Elastic Block Store)는 EC2에 붙이는 네트워크 연결 블록 스토리지다. 하드디스크/SSD 역할을 하지만 인스턴스와 **수명이 분리될 수 있다**는 점이 다르다.

- 인스턴스를 중지/재시작해도 데이터가 남는다(인스턴스 스토어와 가장 큰 차이).
- **같은 AZ 안에서만** 인스턴스에 붙일 수 있다. 다른 AZ로 옮기려면 스냅샷을 거친다.
- 기본은 한 시점에 한 인스턴스에 붙이는 것이다(멀티 어태치는 특정 유형에서만 되는 별도 기능).
- 스냅샷으로 백업하고, 스냅샷에서 새 볼륨을 만들 수 있다.
- 볼륨 유형(gp3, io2, st1 등)에 따라 성능과 가격이 다르다. 범용으로는 gp3를 많이 쓴다.

루트 볼륨은 인스턴스를 만들 때 자동으로 붙고 OS가 들어 있다. 데이터를 따로 두려면 **추가 볼륨**을 만들어 붙인다. OS와 데이터를 나눠 두면 인스턴스를 교체해도 데이터 볼륨만 떼서 새 인스턴스에 붙일 수 있다.

## 전체 흐름

```mermaid
flowchart LR
  A[볼륨 생성<br/>같은 AZ] --> B[인스턴스에 연결 attach]
  B --> C[장치 확인 lsblk]
  C --> D[파일 시스템 생성 mkfs]
  D --> E[마운트 포인트 만들기 mkdir]
  E --> F[마운트 mount]
  F --> G[/etc/fstab 등록<br/>재부팅 후에도 유지/]
```

## 단계별 진행

### 1) 장치 이름 확인

연결하면 리눅스에 블록 장치로 나타난다. Nitro 기반 인스턴스에서는 `/dev/nvme1n1`처럼 보인다. 콘솔에서 `/dev/sdf`로 지정했어도 내부 이름은 다를 수 있다.

```bash
lsblk
# NAME          MAJ:MIN RM SIZE RO TYPE MOUNTPOINT
# nvme0n1       259:0    0   8G  0 disk
# └─nvme0n1p1   259:1    0   8G  0 part /
# nvme1n1       259:2    0  20G  0 disk            <-- 새로 붙인 디스크 (마운트 지점 없음)
```

### 2) 파일 시스템 만들기

새 볼륨은 빈 디스크라서 파일 시스템(ext4, xfs 등)을 만들어야 파일을 쓸 수 있다. 먼저 비어 있는지 확인한다. **데이터가 있는 볼륨에 `mkfs`를 하면 전부 지워진다.**

```bash
# 파일 시스템이 있는지 확인 (출력이 "data"면 비어 있음)
sudo file -s /dev/nvme1n1

# 비어 있을 때만 생성
sudo mkfs -t xfs /dev/nvme1n1      # 또는 ext4: sudo mkfs -t ext4 /dev/nvme1n1
```

### 3) 마운트

마운트는 이 디스크를 디렉터리 트리의 어느 위치에 붙일지 정하는 작업이다.

```bash
sudo mkdir -p /data
sudo mount /dev/nvme1n1 /data
df -hT /data     # 용량과 파일 시스템 유형 확인
```

이제 `/data`에 쓴 파일은 새 디스크에 저장된다.

### 4) 재부팅 후에도 유지: /etc/fstab

`mount` 명령으로 한 마운트는 **재부팅하면 사라진다.** 영구 설정은 `/etc/fstab`에 적는다. 장치 이름(`/dev/nvme1n1`) 대신 **UUID**를 쓰는 게 안전하다. 재부팅 때 장치 이름 순서가 바뀔 수 있기 때문이다.

```bash
sudo blkid /dev/nvme1n1
# /dev/nvme1n1: UUID="1a2b3c4d-...." TYPE="xfs"

# /etc/fstab 에 한 줄 추가
echo 'UUID=1a2b3c4d-....  /data  xfs  defaults,nofail  0  2' | sudo tee -a /etc/fstab

# 재부팅 전에 문법 점검 (오류가 있으면 부팅이 실패할 수 있음)
sudo mount -a
```

`nofail`은 **디스크가 없어도 부팅을 계속하라**는 옵션이다. 없으면 볼륨이 떨어져 있을 때 부팅이 멈추고, 원격으로는 복구하기 어려워진다. 운영 환경에서는 거의 필수다.

## user-data로 자동화

수업에서는 `volume-userdata.txt`로 이 과정을 자동화했다. 볼륨이 비어 있을 때만 포맷하고, 마운트하고, fstab에 등록하는 흐름이다. 아래는 그 개념을 옮긴 예시다.

```bash
#!/bin/bash
DEV=/dev/nvme1n1
MNT=/data

# 장치가 나타날 때까지 대기
for i in $(seq 1 30); do [ -b "$DEV" ] && break; sleep 2; done

# 파일 시스템이 없을 때만 포맷 (데이터 보호)
if [ "$(file -s -b $DEV)" = "data" ]; then
  mkfs -t xfs "$DEV"
fi

mkdir -p "$MNT"
UUID=$(blkid -s UUID -o value "$DEV")
grep -q "$UUID" /etc/fstab || echo "UUID=$UUID $MNT xfs defaults,nofail 0 2" >> /etc/fstab
mount -a
```

`mount-mysql-userdata`처럼 MySQL이 붙은 파일도 같은 맥락이다. DB 데이터 디렉터리(`/var/lib/mysql`)를 별도 볼륨에 두면 OS 디스크가 가득 차는 문제를 피하고, 스냅샷으로 데이터만 백업하기도 쉽다.

## 볼륨 용량 늘리기 (온라인 확장)

EBS는 **콘솔에서 볼륨 크기를 늘린 뒤 OS에서 파일 시스템도 확장**해야 한다. 둘 다 해야 늘어난 용량을 쓸 수 있다.

```bash
# xfs: 마운트된 상태에서 확장
sudo xfs_growfs -d /data

# ext4: 장치 기준으로 확장
sudo resize2fs /dev/nvme1n1
```

축소는 지원되지 않는다. 줄이려면 새 볼륨을 만들어 데이터를 옮긴다.

## 자주 하는 실수

- 인스턴스와 **다른 AZ**에 볼륨을 만들어서 attach 목록에 안 보임.
- 파일 시스템을 만들지 않고 `mount`부터 해서 `wrong fs type` 오류.
- `/etc/fstab` 오타 상태로 재부팅해서 부팅 실패 → 항상 `mount -a`로 먼저 검증하고 `nofail`을 붙인다.
- 마운트 지점 아래에 원래 파일이 있으면 마운트 후 **가려져서 안 보인다**. 지워진 건 아니고, 마운트를 해제하면 다시 보인다.
- 인스턴스 종료 시 "종료 시 삭제" 옵션 때문에 데이터 볼륨까지 사라짐 → 추가 볼륨은 이 옵션을 꺼 두는 게 안전하다.

## 정리

- attach는 디스크를 꽂는 것, 포맷+마운트는 쓸 수 있게 만드는 것이다.
- 순서는 `lsblk → mkfs → mkdir → mount → fstab(UUID, nofail) → mount -a`다.
- 볼륨은 AZ에 묶이고, 스냅샷으로 백업하고, 용량은 늘리기만 된다.
- 서버 기초는 여기까지다. 다음 Part는 서버 안에서 쓰는 리눅스 명령어다.

## 참고 자료

- [Make an Amazon EBS volume available for use](https://docs.aws.amazon.com/ebs/latest/userguide/ebs-using-volumes.html)
- [Step 2: Make the data volume available for use - Amazon EC2](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/step2-make-data-volume-available.html)
- 수업 자료: `실습_인스턴스_생성과_함께_볼륨_추가.pdf`, `volume-userdata.txt`, `mount-mysql-userdata.txt`
