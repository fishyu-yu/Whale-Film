// Major open-source components shown on /open-source. Versions and licences
// were verified against each package's LICENSE file; the full inventory is in
// docs/DEPENDENCIES.md and docs/THIRD_PARTY_LICENSES.md.

export type Component = {
  name: string;
  author: string;
  license: string;
  url: string;
  use: string;
};

export const COMPONENTS: Component[] = [
  {
    name: "Abyss (abyss-jellyfin)",
    author: "Om Gupta",
    license: "MIT",
    url: "https://github.com/AumGupta/abyss-jellyfin",
    use: "前台视觉主题与 Spotlight 结构（快照 2f80917，已移除远程字体导入）",
  },
  {
    name: "Material Icons Round",
    author: "Google",
    license: "Apache-2.0",
    url: "https://github.com/google/material-design-icons",
    use: "图标字体（随 Abyss 主题本地化）",
  },
  {
    name: "Next.js",
    author: "Vercel, Inc.",
    license: "MIT",
    url: "https://github.com/vercel/next.js",
    use: "应用框架、路由与服务端渲染",
  },
  {
    name: "React",
    author: "Meta Platforms, Inc. and affiliates",
    license: "MIT",
    url: "https://github.com/facebook/react",
    use: "界面库",
  },
  {
    name: "Video.js 10",
    author: "Video.js contributors",
    license: "Apache-2.0",
    url: "https://github.com/videojs/video.js",
    use: "视频播放器与播放界面",
  },
  {
    name: "hls.js",
    author: "Dailymotion",
    license: "Apache-2.0",
    url: "https://github.com/video-dev/hls.js",
    use: "HLS 流解析（经 Video.js 适配器）",
  },
  {
    name: "Better Auth",
    author: "Bereket Engida",
    license: "MIT",
    url: "https://github.com/better-auth/better-auth",
    use: "注册登录、会话、密码哈希与角色管理",
  },
  {
    name: "Prisma ORM",
    author: "Prisma",
    license: "Apache-2.0",
    url: "https://github.com/prisma/orm",
    use: "数据库访问与迁移",
  },
  {
    name: "node-postgres (pg)",
    author: "Brian Carlson",
    license: "MIT",
    url: "https://github.com/brianc/node-postgres",
    use: "PostgreSQL 驱动",
  },
  {
    name: "shadcn/ui",
    author: "shadcn",
    license: "MIT",
    url: "https://github.com/shadcn-ui/ui",
    use: "界面组件（复制到 src/components/ui）",
  },
  { name: "cn", author: "shadcn", license: "MIT", url: "https://github.com/shadcn-ui/cn", use: "Tailwind 类名合并" },
  {
    name: "Radix UI",
    author: "WorkOS",
    license: "MIT",
    url: "https://github.com/radix-ui/primitives",
    use: "无障碍交互基础组件",
  },
  {
    name: "Tailwind CSS",
    author: "Tailwind Labs, Inc.",
    license: "MIT",
    url: "https://github.com/tailwindlabs/tailwindcss",
    use: "样式",
  },
  {
    name: "Lucide",
    author: "Lucide Icons and Contributors",
    license: "ISC",
    url: "https://github.com/lucide-icons/lucide",
    use: "图标",
  },
  {
    name: "Zod",
    author: "Colin McDonnell",
    license: "MIT",
    url: "https://github.com/colinhacks/zod",
    use: "输入与配置校验",
  },
  {
    name: "AWS SDK for JavaScript v3",
    author: "AWS SDK for JavaScript Team (Amazon)",
    license: "Apache-2.0",
    url: "https://github.com/aws/aws-sdk-js-v3",
    use: "S3 兼容存储 Provider",
  },
  {
    name: "@ctrl/video-filename-parser",
    author: "Scott Cooper",
    license: "MIT",
    url: "https://github.com/scttcper/video-filename-parser",
    use: "影视文件名识别",
  },
  {
    name: "date-fns",
    author: "Sasha Koss and Lesha Koss",
    license: "MIT",
    url: "https://github.com/date-fns/date-fns",
    use: "日期格式化",
  },
  {
    name: "pino",
    author: "Matteo Collina, David Mark Clements and the Pino contributors",
    license: "MIT",
    url: "https://github.com/pinojs/pino",
    use: "结构化日志",
  },
  {
    name: "Sonner",
    author: "Emil Kowalski",
    license: "MIT",
    url: "https://github.com/emilkowalski/sonner",
    use: "消息提示",
  },
];
