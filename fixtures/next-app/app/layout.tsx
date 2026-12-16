import type { ReactNode } from "react";
import { Header, Footer } from "../components/Layout";
import "./style.css";

export const metadata = {
  title: "Three Parks | National park guide",
  description: "Compare Yellowstone, Yosemite and Zion and plan a visit to a US national park.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="en">
    <body>
      <Header />
      <main>{children}</main>
      <Footer />
    </body>
  </html>;
}
