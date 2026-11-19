"use client";

import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";

const FAQS = [
  {
    q: "Can I move my existing website to NexoraEdge?",
    a: "Yes. Our migration team moves your files, databases and email free of charge — most migrations finish within 24 hours with zero downtime.",
  },
  {
    q: "Is there really a free plan?",
    a: "Yes. The Free plan hosts 1 website with 1 GB of NVMe storage, 10 GB monthly traffic, a free SSL certificate and an email mailbox — forever, with no credit card required. It is the easiest way to try the platform before upgrading to Starter, Business or Pro.",
  },
  {
    q: "What happens after the promotional period ends?",
    a: "Your plan renews at the standard rate shown at checkout — no surprise pricing. You can upgrade, downgrade or cancel any time from your dashboard.",
  },
  {
    q: "Do I need to buy hosting to register a domain?",
    a: "No. Domains can be registered on their own with free DNS management and WHOIS privacy, and you can point them anywhere you like.",
  },
  {
    q: "Is SSL really free?",
    a: "Yes — automatic Let's Encrypt SSL certificates are included on all plans for every domain you host, renewed in the background forever.",
  },
  {
    q: "What is the money-back policy?",
    a: "Hosting plans carry a 30-day money-back guarantee, no questions asked. Domain registrations are refundable within 5 days of purchase.",
  },
  {
    q: "How is NexoraEdge different from bigger hosts?",
    a: "We run on modern NVMe-only hardware with LiteSpeed, and we deliberately keep the dashboard fast and simple. You get enterprise infrastructure without enterprise complexity.",
  },
];

export function Faq() {
  return (
    <section id="faq" className="scroll-mt-24 py-20 sm:py-28">
      <div className="mx-auto max-w-3xl px-4 sm:px-6 lg:px-8">
        <div className="text-center">
          <h2 className="text-3xl font-bold tracking-tight sm:text-4xl">
            Questions, <span className="text-gradient">answered</span>
          </h2>
        </div>
        <Accordion type="single" collapsible className="mt-10 glass-card rounded-2xl px-6">
          {FAQS.map((f, i) => (
            <AccordionItem key={f.q} value={`item-${i}`} className="border-white/[0.06]">
              <AccordionTrigger className="text-left text-[15px] font-medium hover:no-underline py-5">
                {f.q}
              </AccordionTrigger>
              <AccordionContent className="text-sm text-muted-foreground leading-relaxed">
                {f.a}
              </AccordionContent>
            </AccordionItem>
          ))}
        </Accordion>
      </div>
    </section>
  );
}
