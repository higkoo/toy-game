# 人格小分队 · 16 型人格测试

一个放在 B 站 Toy 里的**分年龄人格测试小工具**。四个颜色的小人代表四色阵营（NT 紫 / NF 绿 / SJ 蓝 / SP 黄），先选年龄段，再进入对应题库，答完 20–30 道二选一情景题，得到四字母类型加一个稳定度字母，并可生成 750×1280 分享海报。

纯前端、零后端、零外部依赖，单文件自包含；结果只存在访问者本机的 `localStorage`，不上传。

## 玩法

- **四档年龄**：小学 8–12 岁（`kid`，20 题）、中学 13–18 岁（`teen`，25 题）、青年 19–25 岁（`young`，30 题）、成年 26+（`adult`，30 题），共 105 道原创中文情景题。小学生用学校里的场景，成年人多一点生活与工作的比喻。
- **四维 + 稳定度**：E/I 能量方向、S/N 信息接收、T/F 决策方式、J/P 生活安排；第五字母 A/T 表示坚定 / 谨慎。结果页会说明第五字母不改变前四个字母。
- **二选一强制选择**：选项左右顺序每局随机；每条轴首个作答项权重为 2，使各轴总分恒为奇数，避免 50/50 平局只能靠默认值。
- **结果页**：类型揭晓、五条维度条、三个长处、两个坑、合拍类型、稳定度、第二候选（最小分差 ≤14 时）、一句话介绍。
- **分享**：Canvas 生成 750×1280 海报，支持复制文案。
- **图鉴与记录**：16 型小人图鉴可点开详情；历史结果最多保留 8 条；答到一半退出可断点续答。
- **动效**：点击粒子、每 5 题提示、里程碑、结果彩纸（只落左右两侧）；`prefers-reduced-motion` 下自动关闭。

## 计分口径

每条维度二选一计分，按轴汇总后换算百分比；第 5 字母 A/T 单独计算，不参与前四字母。测试为娱乐向自我观察，不是官方 MBTI，也不用于任何诊断或评价。

## 文件

```
persona-squad/
├── README.md
├── src/
│   ├── index.html          # 全站（HTML/CSS/JS 单文件，约 70 KB）
│   └── img/
│       ├── icon.svg        # 512×512 图标（内嵌 PNG，GitHub 可直接预览）
│       └── poster.svg      # 1200×900 封面（内嵌 JPG）
└── tools/
    └── export_assets.py    # 从 SVG 还原 Toy 上传用的 icon.png / poster.jpg
```

`src/img/*.svg` 是带内嵌位图的单文件素材容器：仓库里用 SVG 保存，GitHub 可直接预览；Toy 的 `--icon` / `--poster` 需要 PNG / JPG，发布前跑一次导出脚本即可。导出的两个位图已在 `.gitignore` 中忽略，不重复入库。

## 发布

线上：<https://www.bilibili.com/toy/persona-squad/index.html>（2026-12-06 提交审核，作品 id `63133729422336`；审核通过前链接不可访问）

```bash
python3 persona-squad/tools/export_assets.py

toy create ./persona-squad/src \
  --title "人格小分队 · 16 型人格测试" \
  --slug persona-squad \
  --category TEST \
  --theme light \
  --visibility public \
  --poster ./persona-squad/src/img/poster.jpg \
  --icon ./persona-squad/src/img/icon.png \
  --yes
```

版本：`v1.0.0`（2026-12-06）
