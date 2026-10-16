# 映集 · Abyss 电影资料站

基于 [AumGupta/abyss-jellyfin](https://github.com/AumGupta/abyss-jellyfin) 的开源样式及 Spotlight 页面结构改造。上游快照：`2f809171ed7f3a34b5e78297608b5f2b63dd3f0f`。原主题为 Jellyfin 的 CSS 主题，并不是独立电影数据库；此版本将主题和 Spotlight 结构适配到不依赖 Jellyfin 登录的静态电影资料站。

## 本地运行

在此目录执行 `node server.mjs`，打开终端显示的本地地址。

## 功能

- 精选电影的本地海报，12 部电影另附背景图。
- 中文片名、英文片名、导演搜索，支持以空格分隔多个关键词。
- 电影类型、国家地区、年代组合筛选，支持上映时间和片名排序。
- 电影详情、剧情、导演、片长、地区、资料来源和相关电影。
- **点击封面、查看详情和搜索均不产生历史。** 只有主动点击“标记看过”才记录，重复标记不会产生重复项。支持取消标记、单条删除、清空和跨标签页同步。
- 历史保存在当前浏览器的 localStorage 中，无账号、无跨设备同步。
- 手机、平板、桌面响应式布局；键盘 `/` 聚焦搜索，Escape 关闭详情。

`dist` 为可直接部署的产物，`catalog.json` 为可扩展电影资料。此版不包含视频播放功能，也不需要虚拟视频文件。新增电影可直接补充 catalog.json 和对应海报文件。

## 上游复用与修改

`dist/vendor/abyss/abyss.css` 来自 Abyss 原版，保留全部样式，移除了 Google Fonts 网络导入，并将图标字体改成本地文件。`spotlight.css` 保留原版；首页复用其 backdrop/content/title/meta/plot/buttons/carousel-dots 结构、遮罩、元数据标签和动画，用 `app.css` 覆盖为响应式资料站。原作者 MIT License 保存在同目录。页面页脚提供上游链接和许可证入口。

本地电影素材来自工作区已有的电影资料及预览素材（TMDB / Cinemeta / Wikipedia），只复制图片与资料；没有复制 Jellyfin 程序、账号、令牌、配置或示例视频。各电影的原始资料链接在详情中可访问。
