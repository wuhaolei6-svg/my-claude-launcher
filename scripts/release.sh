#!/usr/bin/env bash
# 一键发布 my-claude-launcher：升版本 + 提交 + 推送（Gitee）。
# Windows 的 NSIS 打包与 Gitee Release 上传仍由 scripts/release.ps1 完成（需 GITEE_TOKEN）。
#
# 用法：./scripts/release.sh 1.0.3
set -euo pipefail
cd "$(dirname "$0")/.."

V="${1:?用法: release.sh <x.y.z>}"
[[ "$V" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "错误：版本号必须是 x.y.z"; exit 1; }

if [[ -n "$(git status --porcelain)" ]]; then
  echo "错误：工作区有未提交改动，请先提交或还原。"; exit 1
fi

BRANCH="$(git branch --show-current)"
echo "== 1/3 升版本到 $V =="
npm version "$V" --no-git-tag-version --allow-same-version

echo "== 2/3 提交并推送到 Gitee =="
git add package.json package-lock.json
git commit -m "chore: bump version to $V" \
  -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
git push origin "$BRANCH"
git push origin "$BRANCH":main

echo "== 3/3 打包并发布 Release（Windows + GITEE_TOKEN）=="
if [[ "$(uname -s)" == *MINGW* || "$(uname -s)" == *CYGWIN* || -n "${WINDIR:-}" ]]; then
  exec powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/release.ps1
fi

cat <<EOF
本机不是 Windows，无法打包 NSIS。请在 Windows 机器上执行：

  git pull
  \$env:GITEE_TOKEN = '<你的 Gitee 令牌>'
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/release.ps1

发布后地址：https://gitee.com/whl555/my-claude-launcher/releases/tag/v$V
EOF
