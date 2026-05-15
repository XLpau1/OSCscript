#!/bin/bash
# 离线模式签名脚本
# 在飞牛 NAS 上按需执行：联网 → 签名 → 断网
# 配合 cron 使用: 0 9 * * * /opt/osc-signer/sign-once.sh

set -e
cd "$(dirname "$0")"

echo "[$(date '+%Y-%m-%d %H:%M:%S')] === 单次签名任务开始 ==="

# 联网（根据你的飞牛网络接口调整，常见的是 eth0 或 ovs_eth0）
# 飞牛 Docker 默认已联网，如需要手动控制网络可取消注释:
# nmcli connection up eth0 2>/dev/null || true
# sleep 5

# 执行签名
docker compose up -d
sleep 10

# 等待一轮签名完成（容器内首次立即执行）
docker compose logs --tail 30

# 断网（可选——如果 NAS 平时不需要联网）
# nmcli connection down eth0 2>/dev/null || true

echo "[$(date '+%Y-%m-%d %H:%M:%S')] === 签名任务结束 ==="