import './globals.css';

export const metadata = {
  title: 'Trader BI — Hyperliquid Trading Analytics',
  description: 'Hyperliquid 트레이딩 복기와 분석 도구. 지갑 주소만 입력하면 끝.',
  openGraph: {
    title: 'Trader BI',
    description: 'Hyperliquid 트레이딩 복기와 분석 도구',
    type: 'website',
  },
};

export default function RootLayout({ children }) {
  return (
    <html lang="ko">
      <head>
        <link rel="icon" href="/favicon.ico" />
      </head>
      <body>{children}</body>
    </html>
  );
}
