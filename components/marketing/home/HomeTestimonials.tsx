"use client";

import * as React from "react";
import useEmblaCarousel from "embla-carousel-react";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { Container } from "@/components/marketing/Container";
import { CARD, ROUND_BUTTON, SectionHead } from "@/components/marketing/SectionHead";
import { Reveal } from "@/components/motion/Reveal";
import { Avatar } from "@/components/ui/Avatar";
import { V2_AVATAR } from "@/components/v2/ui";
import { useHomeContent } from "@/components/marketing/home/HomeContent";
import { useApp } from "@/lib/store/AppProvider";
import type { TopicReview } from "@/lib/types";
import { cn } from "@/lib/utils";

/**
 * The reviews the admin featured (Admin → Reviews), from learners and added by
 * hand. Hidden entirely until there is at least one, like the mentors and books strips.
 */
export function HomeTestimonials() {
  const c = useHomeContent();
  const { loadTopicReviews, hydrated } = useApp();
  const [reviews, setReviews] = React.useState<TopicReview[]>([]);
  React.useEffect(() => {
    if (!hydrated) return;
    let active = true;
    loadTopicReviews(null).then((list) => active && setReviews(list));
    return () => {
      active = false;
    };
    // One read once the store is ready; loadTopicReviews changes with every store update.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hydrated]);
  const [emblaRef, emblaApi] = useEmblaCarousel({ align: "start", containScroll: "trimSnaps" });
  const [canPrev, setCanPrev] = React.useState(false);
  const [canNext, setCanNext] = React.useState(false);

  React.useEffect(() => {
    if (!emblaApi) return;
    const sync = () => {
      setCanPrev(emblaApi.canScrollPrev());
      setCanNext(emblaApi.canScrollNext());
    };
    sync();
    emblaApi.on("select", sync).on("reInit", sync);
    return () => {
      emblaApi.off("select", sync).off("reInit", sync);
    };
  }, [emblaApi]);

  if (!reviews.length) return null;

  return (
    <section className="py-16 sm:py-20">
      <Container width="wide">
        <Reveal className="flex flex-wrap items-end justify-between gap-6">
          <SectionHead tag={c.testimonialsTag} title={c.testimonialsTitle} />

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => emblaApi?.scrollPrev()}
              disabled={!canPrev}
              aria-label="Previous testimonial"
              className={ROUND_BUTTON}
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => emblaApi?.scrollNext()}
              disabled={!canNext}
              aria-label="Next testimonial"
              className={ROUND_BUTTON}
            >
              <ArrowRight className="h-4 w-4" />
            </button>
          </div>
        </Reveal>

        <div className="-mx-5 -mb-8 mt-4 overflow-hidden px-5 py-8" ref={emblaRef}>
          <div className="-ml-5 flex touch-pan-y">
            {reviews.map((t) => (
              <div
                key={t.id}
                className="min-w-0 shrink-0 grow-0 basis-[88%] pl-5 sm:basis-[58%] lg:basis-[40%]"
              >
                <figure className={cn(CARD, "flex h-full flex-col p-7 sm:p-8")}>
                  <blockquote className="flex-1 text-pretty text-base leading-7 text-heading">
                    &ldquo;{t.review}&rdquo;
                  </blockquote>
                  <figcaption className="mt-7 flex items-center gap-3.5">
                    <Avatar src={null} name={t.name} size={42} className={V2_AVATAR} />
                    <div className="min-w-0">
                      <p className="truncate font-heading text-[15px] font-semibold text-heading">{t.name}</p>
                      {t.title && <p className="truncate text-xs font-medium text-muted">{t.title}</p>}
                    </div>
                  </figcaption>
                </figure>
              </div>
            ))}
          </div>
        </div>
      </Container>
    </section>
  );
}
