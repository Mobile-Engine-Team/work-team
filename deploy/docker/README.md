# Docker 部署（db + api + web）

```sh
cp .env.example .env
# 编辑 JWT_SECRET、密码与对外 URL
docker compose --env-file .env up -d --build
```

说明见 [docs/docker-deployment.md](../../docs/docker-deployment.md)。

桌面客户端在菜单中填写 `MULTICA_PUBLIC_URL` 即可连此 API；未填写时仍使用本机服务。
