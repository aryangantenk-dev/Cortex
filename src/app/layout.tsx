import type { Metadata, Viewport } from "next";
import { cookies, headers } from "next/headers";
import { IBM_Plex_Sans, JetBrains_Mono } from "next/font/google";
import AuthProvider from "@/components/AuthProvider";
import { LocaleProvider } from "@/components/LocaleProvider";
import {
  LOCALE_COOKIE_KEY,
  extractCountryFromHeaders,
  resolveLocaleFromSignals,
  translate,
  type ResolvedLocaleState,
} from "@/lib/i18n";
import "./globals.css";
import "./perf.css";

const ibmPlexSans = IBM_Plex_Sans({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-ibm-plex-sans",
  display: "swap",
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-jetbrains-mono",
  display: "swap",
});

const FAVICON_DATA_URI =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='8' fill='%230A0A0B'/%3E%3Cpolygon points='16,5 25.5,10.5 25.5,21.5 16,27 6.5,21.5 6.5,10.5' fill='none' stroke='%23E4E4E7' stroke-width='1.5' stroke-linejoin='round'/%3E%3Cpath d='M16 5 L16 27 M6.5 10.5 L25.5 21.5 M25.5 10.5 L6.5 21.5' stroke='%23A1A1AA' stroke-width='1.1'/%3E%3Ccircle cx='16' cy='16' r='2' fill='%23F4F4F5'/%3E%3C/svg%3E";

async function resolveServerLocale(): Promise<ResolvedLocaleState> {
  const [reqHeaders, cookieStore] = await Promise.all([headers(), cookies()]);
  const cookiePref = cookieStore.get(LOCALE_COOKIE_KEY)?.value ?? null;
  const countryCode = extractCountryFromHeaders(reqHeaders);
  const acceptLanguage = reqHeaders.get("accept-language");
  return resolveLocaleFromSignals({
    preference: cookiePref,
    countryCode,
    countrySource: "ip-header",
    acceptLanguage,
  });
}

export async function generateMetadata(): Promise<Metadata> {
  const resolved = await resolveServerLocale();
  return {
    title: translate(resolved.locale, "meta.title"),
    description: translate(resolved.locale, "meta.description"),
    icons: {
      icon: FAVICON_DATA_URI,
    },
  };
}

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#080809",
};

const THEME_INIT_SCRIPT = `
(function() {
  try {
    var raw = localStorage.getItem('kimi_editorial_settings_v1') || localStorage.getItem('kimi_editorial_settings');
    var theme = raw ? JSON.parse(raw).theme : null;
    if (theme === 'light') {
      document.documentElement.classList.remove('dark');
    } else {
      document.documentElement.classList.add('dark');
    }
    var themeMeta = document.querySelector('meta[name="theme-color"]');
    if (!themeMeta) {
      themeMeta = document.createElement('meta');
      themeMeta.setAttribute('name', 'theme-color');
      document.head.appendChild(themeMeta);
    }
    themeMeta.setAttribute('content', theme === 'light' ? '#FAFAFA' : '#080809');
    themeMeta.removeAttribute('media');
  } catch (e) {
    document.documentElement.classList.add('dark');
  }
})();
`;

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const initialLocaleState = await resolveServerLocale();

  return (
    <html
      lang={initialLocaleState.locale}
      className={`dark ${ibmPlexSans.variable} ${jetbrainsMono.variable}`}
      suppressHydrationWarning
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="min-h-dvh bg-[var(--bg-page)] font-sans text-[var(--ink-primary)] antialiased selection:bg-zinc-700 selection:text-zinc-100">
        <LocaleProvider initialState={initialLocaleState}>
          <AuthProvider>{children}</AuthProvider>
        </LocaleProvider>
      </body>
    </html>
  );
}
