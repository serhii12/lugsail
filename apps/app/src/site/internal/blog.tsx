import * as stylex from "@stylexjs/stylex";
import { useLocale, useTranslations } from "use-intl";

import { layout } from "../../client/ui/layout.ts";
import { Muted, Title } from "../../client/ui/primitives.tsx";
import { formatFor } from "../../language/format.ts";
import { addressOf } from "./page.ts";
import type { Post } from "./posts.ts";

const PostDate = ({ date }: Pick<Post, "date">) => (
  <Muted>
    <time dateTime={date}>{formatFor(useLocale()).date(new Date(date))}</time>
  </Muted>
);

export const BlogPost = ({ post }: { readonly post: Post }) => (
  <article {...stylex.props(layout.stack)}>
    <Title>{post.title}</Title>
    <PostDate date={post.date} />
    {/* Only markdown-it writes this, with HTML in the text turned off. site.test.ts plants a script. */}
    {/* react-doctor-disable-next-line react-doctor/dangerous-html-sink */}
    <div {...stylex.props(layout.stack)} dangerouslySetInnerHTML={{ __html: post.html }} />
  </article>
);

export const BlogList = ({ posts }: { readonly posts: ReadonlyArray<Post> }) => {
  const t = useTranslations("blog");

  return (
    <>
      <Title>{t("title")}</Title>
      <p>{t("description")}</p>
      {posts.map((post) => (
        <article key={post.path} {...stylex.props(layout.stack)}>
          <h2>
            <a href={addressOf(post)} {...stylex.props(layout.link)}>
              {post.title}
            </a>
          </h2>
          <PostDate date={post.date} />
          <p>{post.description}</p>
        </article>
      ))}
    </>
  );
};
