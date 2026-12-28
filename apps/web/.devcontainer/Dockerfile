FROM node:lts

RUN npm install -g pnpm

# 兼容旧版初始化脚本写入的 GitHub 别名，无需挂载宿主机的 SSH 配置。
COPY github.conf /etc/ssh/ssh_config.d/

USER node
