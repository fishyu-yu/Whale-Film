import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = { title: "关于" };

export default function AboutPage() {
  return (
    <section className="library prose-page" aria-labelledby="library-title">
      <div className="section-heading">
        <div>
          <div className="overline">ABOUT YINGJI</div>
          <h2 id="library-title">
            关于映集<span className="heading-dot">.</span>
          </h2>
        </div>
      </div>
      <div className="prose">
        <p>
          映集是一个轻量化的影视网站：管理员统一配置经过授权的媒体来源并维护片库，用户注册后即可浏览、搜索、收藏和观看，无需连接自己的网盘。
        </p>
        <h3>视频从哪里来</h3>
        <p>
          网站本身不保存视频文件。播放时服务器只签发短时有效的播放授权，视频由媒体提供方（例如 S3
          兼容对象存储）直接传输到浏览器。
        </p>
        <p>
          夸克网盘目前没有允许服务器为公众提供在线播放的公开授权接口，因此不会以
          Cookie、逆向接口或模拟客户端等方式接入，相关 Provider 处于“不可用”状态。
        </p>
        <h3>影视资料从哪里来</h3>
        <p>
          作品名称、简介、演职员与季集信息由管理员从元数据提供方（例如 TMDB）导入并审核，与视频文件分开管理。本站并非由
          TMDB 运营，也未获得其认可，详见 <Link href="/credits">海报与资料来源</Link>。
        </p>
        <h3>版权</h3>
        <p>
          所有影视作品、图片与文字的版权归其原始权利人所有。来源与授权说明见 <Link href="/credits">海报与资料来源</Link>
          ，使用的开源软件见 <Link href="/open-source">开源组件</Link>。
        </p>
      </div>
    </section>
  );
}
