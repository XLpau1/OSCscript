#!/bin/bash
# OSC 签名服务部署脚本
# 在飞牛 NAS 上执行

set -e

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR"

echo "=== OSC 签名服务部署 ==="
echo ""

# 检查 docker 是否可用
if ! command -v docker &> /dev/null; then
    echo "[错误] 未检测到 Docker，请先在飞牛 NAS 上安装 Docker"
    exit 1
fi

if ! command -v docker-compose &> /dev/null && ! docker compose version &> /dev/null; then
    echo "[错误] 未检测到 docker-compose"
    exit 1
fi

# 检查私钥
if [ ! -f "private_key.pem" ]; then
    echo "[错误] private_key.pem 未找到"
    echo "请将私钥文件复制到当前目录:"
    echo "  cp /path/to/private_key.pem $SCRIPT_DIR/"
    exit 1
fi
echo "[✓] 私钥文件已就绪"

# 检查 .env
if [ ! -f ".env" ]; then
    cp .env.example .env
    echo ""
    echo "[!] 已创建 .env 文件，请编辑以下配置:"
    echo "    nano $SCRIPT_DIR/.env"
    echo ""
    echo "  必须修改的项目:"
    echo "    1. CLOUD_URL - 阿里云服务器地址"
    echo "    2. INTERNAL_TOKEN - 与服务端一致的 Token"
    echo ""
    echo "  编辑完成后重新运行: bash deploy.sh"
    exit 0
fi
echo "[✓] .env 配置已就绪"

# 检查 INTERNAL_TOKEN
source .env 2>/dev/null || true
if [ -z "$INTERNAL_TOKEN" ] || [ "$INTERNAL_TOKEN" = "在此填入服务端输出的 INTERNAL_TOKEN" ]; then
    echo "[错误] 请先编辑 .env 中的 INTERNAL_TOKEN"
    exit 1
fi

# 停止旧容器（如果存在）
docker compose down 2>/dev/null || true

# 拉取镜像
echo ""
echo "拉取 Node.js Docker 镜像..."
docker pull node:20-alpine

# 启动
echo ""
echo "启动签名服务..."
docker compose up -d

# 等待启动
sleep 3

# 检查状态
if docker compose ps | grep -q "Up"; then
    echo ""
    echo "=== 部署成功 ==="
    echo ""
    echo "查看日志: docker compose logs -f"
    echo "停止服务: docker compose down"
    echo ""
    echo "当前日志:"
    docker compose logs --tail 20
else
    echo ""
    echo "[错误] 服务启动失败，查看日志: docker compose logs"
    exit 1
fi