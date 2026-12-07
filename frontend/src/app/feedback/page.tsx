'use client';

import { ArrowLeft, ArrowUpRight } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';

const cards = [
  {
    title: '报告问题或建议新功能',
    description: '在 GitHub 上报告问题或建议新功能，你的反馈会帮助改进 Meetily。',
    links: [{ label: '打开 GitHub Issues', url: 'https://github.com/Zackriya-Solutions/meetily/issues/new/choose' }],
  },
  {
    title: '加入 Discord 社区',
    description: '与使用和构建 Meetily 的人交流问题、获取帮助、分享想法。',
    links: [{ label: '加入服务器', url: 'https://discord.gg/crRymMQBFH' }],
  },
  {
    title: '关注我们的社交账号',
    description: '关注 Meetily，获取产品动态并参与社区交流。',
    links: [
      { label: 'X', url: 'https://x.com/meetilyai/', icon: 'x' },
      { label: 'Reddit', url: 'https://www.reddit.com/r/meetily/', icon: 'reddit' },
      { label: 'LinkedIn', url: 'https://www.linkedin.com/company/106363062/', icon: 'linkedin' },
      { label: 'YouTube', url: 'https://www.youtube.com/@meetily', icon: 'youtube' },
    ],
  },
  {
    title: '在为团队评估 Meetily？',
    description: '了解在组织中部署和使用 Meetily 的方案与支持。',
    links: [{ label: '了解团队方案', url: 'https://meetily.ai/enterprise?utm_source=open-source' }],
  },
  {
    title: '需要更多能力？',
    description: '使用 Meetily PRO 获得说话人识别、自动会议检测，以及 API、CLI 和 MCP 访问。',
    links: [{ label: '了解 PRO 版', url: 'https://meetily.ai/pro?utm_source=open-source' }],
  },
];

async function openExternalLink(url: string) {
  try {
    await invoke('open_external_url', { url });
  } catch (error) {
    console.error('Failed to open feedback link:', error);
    toast.error('无法打开该链接，请检查默认浏览器后重试。');
  }
}

export default function FeedbackPage() {
  const router = useRouter();

  return (
    <div className="h-screen overflow-y-auto bg-muted">
      <div className="mx-auto w-full max-w-6xl px-8 py-8">
        <button
          type="button"
          onClick={() => router.back()}
          className="flex items-center gap-2 rounded text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2"
        >
          <ArrowLeft aria-hidden="true" className="h-4 w-4" />
          Back
        </button>
        <h1 className="mt-6 mb-8 text-2xl font-medium text-foreground">发送反馈</h1>

        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,300px),1fr))] gap-5">
          {cards.map(card => (
            <article key={card.title} className="flex min-h-40 flex-col rounded-lg border border-border bg-background p-5 pb-3">
              <h2 className="text-lg font-semibold leading-6 text-foreground">{card.title}</h2>
              <p className="mt-2 text-sm leading-5 text-muted-foreground">{card.description}</p>
              <div className="mt-auto flex flex-wrap items-center gap-x-6">
                {card.links.map(link => (
                  <button
                    key={link.url}
                    type="button"
                    onClick={() => void openExternalLink(link.url)}
                    aria-label={`${link.label}`}
                    title={`${link.label}`}
                    className={`inline-flex min-h-11 items-center justify-center gap-1 rounded text-sm font-semibold text-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 ${'icon' in link ? 'min-w-11' : ''}`}
                  >
                    {'icon' in link ? (
                      <svg aria-hidden="true" focusable="false" className="h-5 w-5">
                        <use href={`/social-icons.svg#${link.icon}`} />
                      </svg>
                    ) : (
                      <>
                        {link.label}
                        <ArrowUpRight aria-hidden="true" className="h-3 w-3" />
                      </>
                    )}
                  </button>
                ))}
              </div>
            </article>
          ))}
        </div>
      </div>
    </div>
  );
}
