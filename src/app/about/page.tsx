import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = { title: "关于" };

export default function AboutPage() {
  return (
    <div className="mx-auto max-w-3xl space-y-6 px-4 py-12 leading-relaxed md:px-8">
      <h1 className="text-3xl font-bold tracking-tight">关于 CineFlow</h1>
      <p>
        CineFlow
        是一个轻量化的影视流媒体网站。管理员统一配置经过授权的媒体来源并维护全站影视库，普通用户无需连接自己的网盘，即可浏览、搜索、收藏和观看作品。
      </p>
      <h2 className="pt-4 text-xl font-semibold">视频从哪里来</h2>
      <p>
        网站本身不保存完整的视频文件。播放时，服务器只签发短时有效的播放授权，视频数据由媒体提供方（例如 S3
        兼容对象存储）直接传输到浏览器。
      </p>
      <p>
        对于夸克网盘，我们没有找到允许服务器为公众提供在线播放的公开授权接口，因此不会使用
        Cookie、逆向接口或模拟客户端等方式接入，相关 Provider 处于“不可用”状态。
      </p>
      <h2 className="pt-4 text-xl font-semibold">版权</h2>
      <p>
        所有影视作品、图片与文字的版权归其原始权利人所有。演示内容均为以知识共享许可证发布的开放电影，具体作者与许可证见
        <Link href="/credits" className="mx-1 underline underline-offset-4">
          内容来源
        </Link>
        。 本站使用的开源软件见
        <Link href="/open-source" className="mx-1 underline underline-offset-4">
          开源组件
        </Link>
        。
      </p>
      <p>CineFlow 当前不使用 TMDB 等第三方影视元数据服务；影视信息由管理员录入或根据文件名生成草稿后人工审核。</p>
    </div>
  );
}
