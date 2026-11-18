"use client";

import { Navbar } from "./navbar";
import { Hero } from "./hero";
import { Pricing } from "./pricing";
import { DomainsSection } from "./domains-section";
import { Features } from "./features";
import { Testimonials } from "./testimonials";
import { Faq } from "./faq";
import { CtaBand } from "./cta-band";
import { Footer } from "./footer";

export function Landing() {
  return (
    <div className="flex min-h-screen flex-col">
      <Navbar />
      <main className="flex-1">
        <Hero />
        <Pricing />
        <DomainsSection />
        <Features />
        <Testimonials />
        <Faq />
        <CtaBand />
      </main>
      <Footer />
    </div>
  );
}
