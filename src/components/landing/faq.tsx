"use client";

import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";

const FAQS = [
  {
    q: "What can I use NexoraEdge for today?",
    a: "The current preview supports GitHub-connected deployments of supported static website output. It is not yet a general-purpose web host for server-side applications.",
  },
  {
    q: "What are the current static hosting limits?",
    a: "Each website can publish up to 6 MB total, with a maximum of 400 files and 100 KB per file. These are preview limits and are shown in the account dashboard.",
  },
  {
    q: "Can I buy a paid hosting plan?",
    a: "No. Paid checkout is disabled while a payment provider and server-verified payment callbacks are being implemented. Prices shown for paid plans are indicative only.",
  },
  {
    q: "Can I register a domain through NexoraEdge?",
    a: "Not yet. Domain search and registration are not connected to a live registrar, so availability and prices must not be treated as real registration offers.",
  },
  {
    q: "Are managed databases, email and backups included?",
    a: "No. Managed database provisioning, email hosting, automated backups and bandwidth metering are not currently available.",
  },
  {
    q: "Can I deploy Next.js, Laravel or WordPress?",
    a: "Only static output can be published. Server-side features, application runtimes and managed databases are not supported in the current preview.",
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
