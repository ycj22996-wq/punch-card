# Membership Book — 运行镜像
#
# 基础镜像可换。默认用官方 node:22-alpine
# （Pi 官方的 app 镜像 solohost-remote-gateway 也是 node v22 + Alpine 做的，
#   跟生态保持一致能少踩一类差异）。
#
# 本机拉不到 Docker Hub 时，可以用已有的官方 Pi 镜像顶替：
#   docker build --build-arg BASE_IMAGE=pinetwork/solohost-remote-gateway:v2.0.0 -t punchcard:dev .
ARG BASE_IMAGE=node:22-alpine
FROM ${BASE_IMAGE}

# 基础镜像自带 entrypoint（官方 Pi 镜像是 /entrypoint.sh），这里清掉，
# 否则我们的启动命令会被它拦住。
ENTRYPOINT []
WORKDIR /app

COPY package.json ./
# ⭐ 运行时依赖为零 —— 二维码库是 vendored 进仓库的（lib/vendor-qrcode.js）。
#   所以这里不需要 npm install，构建不碰网络，也不受 registry 慢/断的影响。
#   将来真加了 npm 依赖，再在这里加 `RUN npm ci --omit=dev --no-audit --no-fund`。

COPY . .

ENV NODE_ENV=production \
    PUNCHCARD_LISTEN_ADDR=0.0.0.0 \
    PUNCHCARD_PORT=8970 \
    PUNCHCARD_DATA_DIR=/data

EXPOSE 8970

# ⭐ healthcheck 必须显式写。基础镜像可能自带 healthcheck（官方 Pi 镜像就带，
#   打的是它自己的 9180 gateway 端口）；FROM 别人的镜像会把那个一起继承过来，
#   不覆盖的话容器会一直 unhealthy。
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "require('http').get('http://127.0.0.1:'+(process.env.PUNCHCARD_PORT||8970)+'/healthz',r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))"

CMD ["node","--disable-warning=ExperimentalWarning","server.js"]
