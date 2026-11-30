# TODO

## 发布自动化

- [ ] 支持 `pnpm release --all` 联合迭代发布（参见 `scripts/release.mjs`）：
  - 自动检测自上次各端标签以来哪些组件有实质代码变更（`macos`、`agy`、`chrome`），跳过无变更组件或按参数递增版本号。
  - 在自动化流程中编排发布顺序：先发布桌面端组件（`macos`、`agy`），再发布 Chrome 扩展（`v*.*.*`），确保 Chrome 的 `latest` Release Notes 自动带齐最新桌面端下载链接。
  - 统一处理失败回滚或断点续发（避免部分组件已推送、部分失败后状态不一致）。
