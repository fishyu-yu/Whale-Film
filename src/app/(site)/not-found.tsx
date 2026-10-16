import Link from "next/link";

export default function NotFound() {
  return (
    <section className="library">
      <div className="empty-state">
        <span className="material-icons-round" aria-hidden="true">
          search_off
        </span>
        <h3>页面不存在，或作品尚未上线</h3>
        <p>换个关键词搜索，或回到首页看看精选作品。</p>
        <Link className="btn btn-info" href="/">
          返回首页
        </Link>
      </div>
    </section>
  );
}
