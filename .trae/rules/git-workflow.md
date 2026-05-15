# Git 安全网 — 使用规则

## 核心规则：每次改代码前，先打快照

AI 助手在修改任何文件之前，必须先执行：

```bash
git add -A && git commit -m "快照: <简要描述当前状态>"
```

修改完成后，再次提交：

```bash
git add -A && git commit -m "<类型>: <做了什么>"
```

## 操作命令

### 你手动操作时

| 场景 | 命令 |
|------|------|
| 保存当前状态 | `git add -A && git commit -m "快照: xxx"` |
| 查看改了什么 | `git diff` |
| 撤销某个文件的修改 | `git checkout -- 文件名` |
| 撤销所有修改（回到上次提交） | `git checkout .` |
| 回退到之前某个提交 | `git log --oneline` 找到编号 → `git reset --hard 编号` |
| 查看提交历史 | `git log --oneline -10` |
| 暂存当前改动（临时切走） | `git stash` → 回来用 `git stash pop` |

### 推送到 Gitee（备份到云端）

```bash
# 首次
git remote add origin https://gitee.com/你的用户名/oscscript.git
git push -u origin main

# 之后每次
git push
```

## .gitignore 已保护的内容

以下文件**不会被提交**（已在 .gitignore 中配置）：
- `*.pem` — 私钥（nas-signer/private_key.pem 除外）
- `node_modules/` — npm 依赖
- `native/build/` — C++ 编译产物
- `.env` — 环境变量
- `sign_pool/` — 签名池（含 .internal_token）
- `.DS_Store` — macOS 系统文件

## AI 助手必读

每次收到代码修改任务时，第一步永远是：

```bash
cd /Users/xlpaul/Documents/OSCscript
git add -A
git commit -m "快照: <任务名称>前的状态"
```

任务完成后：

```bash
git add -A
git commit -m "<feat/fix/chore>: <具体改了什么>"
```

如果搞砸了，用户可以：
```bash
git diff HEAD            # 看改了什么
git checkout .           # 撤销所有未提交的修改
git reset --hard HEAD    # 回退到上次提交
git reset --hard HEAD~1  # 回退到上上次提交
```