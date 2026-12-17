export const dynamic = 'force-dynamic';

import Link from "next/link";
import Image from "next/image";
import { getJob, getStrapiMediaUrl } from "@/lib/api";
import { Job, StrapiResponse } from "@/lib/types";
// Mindmap tree (switched off, see JobDetailPage):
// import { getJobMindmaps } from "@/lib/api";
// import { JobMindmaps } from "@/lib/types";
// import MindmapPanel from "@/components/MindmapPanel";
import { notFound } from "next/navigation";
import { generateSEOMetadata } from "@/components/SEO";
import { Metadata } from "next";
import Markdown from "@/components/Markdown";
import JobApplyStatus from "@/components/apply/JobApplyStatus";
import SaveJobButton from "@/components/apply/SaveJobButton";
import ExternalApplyLink from "@/components/apply/ExternalApplyLink";
import DownloadPdfLink from "@/components/apply/DownloadPdfLink";
import SkillCards from "@/components/SkillCards";
import FollowChannels from "@/components/FollowChannels";
import { WHATSAPP_CHANNEL_ID } from "@/lib/channels";
import { experienceLevelLabel, jobTypeLabel } from "@/lib/jobLabels";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const jobResponse: StrapiResponse<Job[]> = await getJob(slug);

  if (!jobResponse.data || jobResponse.data.length === 0) {
    return {};
  }

  const job = jobResponse.data[0];
  const company = job.attributes.company?.data;

  const title = job.attributes.metaTitle || `${job.attributes.title} at ${company?.attributes.name || 'Company'}`;
  const description = job.attributes.metaDescription || `${job.attributes.title} position at ${company?.attributes.name}. ${job.attributes.location ? `Location: ${job.attributes.location}` : ''} Apply now!`;
  const keywords = job.attributes.keywords || [
    job.attributes.title,
    company?.attributes.name || '',
    job.attributes.location || '',
    job.attributes.jobType,
    'jobs',
    'public interest technology',
    'aikyam jobs'
  ].filter(Boolean);

  const ogImage = getStrapiMediaUrl(
    job.attributes.socialImage?.data?.attributes?.url ||
    job.attributes.featureImage?.data?.attributes?.url ||
    company?.attributes.featureImage?.data?.attributes?.url
  ) || undefined;

  return generateSEOMetadata({
    title,
    description,
    keywords,
    ogImage,
    canonical: `${process.env.NEXT_PUBLIC_SITE_URL || 'https://aikyamjobs.org'}/jobs/${slug}`,
  });
}

export default async function JobDetailPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const jobResponse: StrapiResponse<Job[]> = await getJob(slug);
  // "Role at a glance" mindmap tree switched off for now (2026-10-30) -- the
  // skills tiles cover what candidates need. To bring it back, restore this
  // fetch, the panel below, and the commented imports at the top:
  // const [jobResponse, mindmaps]: [StrapiResponse<Job[]>, JobMindmaps | null] = await Promise.all([
  //   getJob(slug),
  //   getJobMindmaps(slug),
  // ]);

  if (!jobResponse.data || jobResponse.data.length === 0) {
    notFound();
  }

  const job = jobResponse.data[0];
  const company = job.attributes.company?.data;

  const strapiUrl = process.env.NEXT_PUBLIC_STRAPI_URL || '';
  // The team used to end every JD with a typed "Follow our WhatsApp Channel"
  // line; <FollowChannels> under the tags replaces it, so drop the typed copy.
  // Matched on aikyamjobs' own channel id, so an org's own WhatsApp link in
  // a JD is left alone.
  const withoutChannelLine = (job.attributes.description || '')
    .replace(new RegExp(`^[^\\n]*whatsapp\\.com/channel/${WHATSAPP_CHANNEL_ID}[^\\n]*\\n?`, 'gim'), '')
    .trimEnd();
  const description = strapiUrl
    ? withoutChannelLine.replace(/https?:\/\/localhost:\d+\/uploads\//g, `${strapiUrl}/uploads/`)
    : withoutChannelLine;
  const hasTags = (job.attributes.categories?.data?.length ?? 0) > 0;

  return (
    <div className="min-h-screen bg-background">
      {/* Back Button */}
      <div className="bg-white border-b border-gray-100">
        <div className="container mx-auto px-4 py-4">
          <Link href="/jobs" className="link-brand text-sm font-medium">
            ← Back to all jobs
          </Link>
        </div>
      </div>

      {/* Job Content */}
      <div className="container mx-auto px-4 py-8">
        <div className="max-w-5xl mx-auto grid grid-cols-1 lg:grid-cols-3 gap-8">
          {/* Main Content */}
          <div className="lg:col-span-2">
            <div className="bg-white rounded-lg border border-gray-200 p-5 sm:p-8">
              {/* Header grid. Phones: logo + company + Featured share the
                  first row and the title/meta run the full card width below
                  (a logo column beside the title squeezed long titles to 1-2
                  words per line). sm and up: logo spans all rows on the left,
                  as before; title/meta can also use the space under Featured. */}
              <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-3 sm:gap-x-4 mb-6 pb-6 border-b border-gray-200">
                {company?.attributes.logo?.data ? (
                  <Image
                    src={getStrapiMediaUrl(company.attributes.logo.data.attributes.url)}
                    alt=""
                    width={44}
                    height={44}
                    className="col-start-1 row-start-1 sm:row-span-3 w-10 h-10 sm:w-11 sm:h-11 object-contain rounded-md border border-gray-200"
                  />
                ) : (
                  <span className="col-start-1 row-start-1 sm:row-span-3 w-10 h-10 sm:w-11 sm:h-11 flex items-center justify-center rounded-md border border-gray-200 bg-gray-50 text-base font-semibold text-gray-500">
                    {company?.attributes.name?.charAt(0) ?? '·'}
                  </span>
                )}
                {company && (
                  <Link
                    href={`/companies/${company.attributes.slug}`}
                    className="col-start-2 row-start-1 self-center sm:self-start text-sm font-medium text-gray-600 hover:text-brand sm:mb-1 line-clamp-2"
                  >
                    {company.attributes.name}
                  </Link>
                )}
                {job.attributes.featured && (
                  <span className="col-start-3 row-start-1 self-center sm:self-start rounded bg-gray-100 px-2 py-1 text-xs font-semibold text-gray-700">
                    Featured
                  </span>
                )}
                <h1 className="col-span-3 row-start-2 sm:col-start-2 sm:col-span-2 mt-3 sm:mt-0 mb-2 text-2xl sm:text-3xl font-bold leading-tight tracking-tight text-gray-900 break-words">
                  {job.attributes.title}
                </h1>
                <div className="col-span-3 row-start-3 sm:col-start-2 sm:col-span-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-gray-600">
                  {job.attributes.location && <span>{job.attributes.location}</span>}
                  <span className="h-[3px] w-[3px] rounded-full bg-gray-300" />
                  <span>{jobTypeLabel(job.attributes.jobType)}</span>
                  {job.attributes.experienceLevel && (
                    <>
                      <span className="h-[3px] w-[3px] rounded-full bg-gray-300" />
                      <span>{experienceLevelLabel(job.attributes.experienceLevel)} level</span>
                    </>
                  )}
                  {job.attributes.salary && (
                    <>
                      <span className="h-[3px] w-[3px] rounded-full bg-gray-300" />
                      <span>{job.attributes.salary}</span>
                    </>
                  )}
                  {job.attributes.closingDate && (
                    <>
                      <span className="h-[3px] w-[3px] rounded-full bg-gray-300" />
                      <span>
                        Closes {new Date(job.attributes.closingDate).toLocaleDateString('en-IN', { month: 'short', day: 'numeric' })}
                      </span>
                    </>
                  )}
                </div>
              </div>

              {/* "Role at a glance" tree -- switched off for now, see the note
                  at the top of this function.
              {mindmaps && (
                <MindmapPanel
                  views={[
                    { key: 'role', tab: 'This role', heading: 'Role at a glance', tree: mindmaps.job },
                    ...(mindmaps.company
                      ? [{ key: 'org', tab: `About ${mindmaps.companyName || 'the org'}`, heading: 'Organisation at a glance', tree: mindmaps.company }]
                      : []),
                  ]}
                  event="JD Mindmap Used"
                  eventProps={{ job_slug: job.attributes.slug }}
                />
              )}
              */}

              <SkillCards skills={job.attributes.skills} />

              {/* Render content as Markdown (converted from Ghost HTML) */}
              <Markdown
                content={description}
                className="prose mb-8 text-gray-800 leading-relaxed"
              />

              {job.attributes.categories?.data && job.attributes.categories.data.length > 0 && (
                <div className="pt-8 border-t border-gray-200">
                  <h3 className="text-lg font-semibold text-gray-900 mb-3">Tags</h3>
                  <div className="flex flex-wrap gap-1.5">
                    {job.attributes.categories.data.map((category) => (
                      <Link
                        key={category.id}
                        href={`/tag/${category.attributes.slug}`}
                        className="rounded border border-gray-200 bg-gray-50 px-2 py-0.5 text-[13px] font-medium text-gray-800 transition hover:bg-gray-100 hover:border-gray-300"
                      >
                        {category.attributes.name}
                      </Link>
                    ))}
                  </div>
                </div>
              )}

              <FollowChannels jobSlug={job.attributes.slug} className={hasTags ? 'mt-8' : ''} />
            </div>
          </div>

          {/* Sidebar */}
          <div className="lg:col-span-1">
            <div className="bg-white rounded-lg border border-gray-200 p-6 sticky top-4">
              {/* Secondary actions: Save + Download, a compact muted row that
                  sits above Apply / Application Assist so the primary CTA
                  (and, on gated jobs, its explainer copy directly below it)
                  stays a single uninterrupted unit. */}
              <div className="mb-4 grid grid-cols-2 gap-2">
                <SaveJobButton jobSlug={job.attributes.slug} solo={!job.attributes.mindmapPdf?.data} />

                {job.attributes.mindmapPdf?.data && (
                  <DownloadPdfLink
                    href={getStrapiMediaUrl(job.attributes.mindmapPdf.data.attributes.url)}
                    jobSlug={job.attributes.slug}
                    className="flex min-w-0 items-center justify-center gap-1.5 rounded-md border border-gray-200 bg-gray-50 px-3 py-2 text-xs font-semibold text-gray-600 transition hover:bg-gray-100"
                  >
                    <svg
                      viewBox="0 0 24 24"
                      className="h-3.5 w-3.5 flex-none"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.8"
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        d="M12 3v12m0 0-4-4m4 4 4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"
                      />
                    </svg>
                    PDF
                  </DownloadPdfLink>
                )}
              </div>

              {/* Apply Button */}
              {job.attributes.resolvedApplyMode === 'gated' ? (
                <JobApplyStatus jobSlug={job.attributes.slug} />
              ) : (job.attributes.applicationUrl || job.attributes.applicationEmail) ? (
                <div className="mb-6">
                  {job.attributes.applicationUrl ? (
                    <ExternalApplyLink
                      href={job.attributes.applicationUrl}
                      jobSlug={job.attributes.slug}
                      className="btn-brand block w-full text-center px-6 py-3 rounded-md text-sm font-semibold"
                    >
                      Apply now →
                    </ExternalApplyLink>
                  ) : job.attributes.applicationEmail ? (
                    <ExternalApplyLink
                      href={`mailto:${job.attributes.applicationEmail}`}
                      jobSlug={job.attributes.slug}
                      className="btn-brand block w-full text-center px-6 py-3 rounded-md text-sm font-semibold"
                    >
                      Apply via email →
                    </ExternalApplyLink>
                  ) : null}
                </div>
              ) : null}

              <div className="space-y-4 text-sm">
                {job.attributes.impactArea && (
                  <div>
                    <h4 className="font-semibold text-gray-900 mb-1">Impact Area</h4>
                    <p className="text-gray-700">{job.attributes.impactArea}</p>
                  </div>
                )}

                {job.attributes.location && (
                  <div>
                    <h4 className="font-semibold text-gray-900 mb-1">Location</h4>
                    <p className="text-gray-700">{job.attributes.location}</p>
                  </div>
                )}

                {job.attributes.jobType && (
                  <div>
                    <h4 className="font-semibold text-gray-900 mb-1">Job Type</h4>
                    <p className="text-gray-700">{jobTypeLabel(job.attributes.jobType)}</p>
                  </div>
                )}

                {job.attributes.experienceLevel && (
                  <div>
                    <h4 className="font-semibold text-gray-900 mb-1">Experience Level</h4>
                    <p className="text-gray-700">{experienceLevelLabel(job.attributes.experienceLevel)}</p>
                  </div>
                )}

                {job.attributes.salary && (
                  <div>
                    <h4 className="font-semibold text-gray-900 mb-1">Salary</h4>
                    <p className="text-gray-700">{job.attributes.salary}</p>
                  </div>
                )}

                {job.attributes.closingDate && (
                  <div>
                    <h4 className="font-semibold text-gray-900 mb-1">Application Deadline</h4>
                    <p className="text-gray-700">
                      {new Date(job.attributes.closingDate).toLocaleDateString('en-US', {
                        month: 'long',
                        day: 'numeric',
                        year: 'numeric'
                      })}
                    </p>
                  </div>
                )}

                <div>
                  <h4 className="font-semibold text-gray-900 mb-1">Posted On</h4>
                  <p className="text-gray-700">
                    {new Date(job.attributes.publishedAt).toLocaleDateString('en-US', {
                      month: 'long',
                      day: 'numeric',
                      year: 'numeric'
                    })}
                  </p>
                </div>
              </div>

              {/* Company Info */}
              {company && (
                <div className="mt-6 pt-6 border-t border-gray-200">
                  <h4 className="font-semibold text-gray-900 mb-3 text-sm">About the Company</h4>
                  <div className="flex items-center gap-3 mb-2">
                    {company.attributes.logo?.data && (
                      <Image
                        src={getStrapiMediaUrl(company.attributes.logo.data.attributes.url)}
                        alt={company.attributes.name}
                        width={40}
                        height={40}
                        className="w-10 h-10 object-contain rounded border border-gray-100 flex-shrink-0"
                      />
                    )}
                    <p className="font-semibold text-gray-900">{company.attributes.name}</p>
                  </div>
                  {company.attributes.excerpt && (
                    <p className="text-sm text-gray-600 mb-3">
                      {company.attributes.excerpt.length > 150
                        ? company.attributes.excerpt.slice(0, 150) + '…'
                        : company.attributes.excerpt}
                    </p>
                  )}
                  {company.attributes.industry && (
                    <p className="text-sm text-gray-600 mb-3">{company.attributes.industry}</p>
                  )}
                  <Link
                    href={`/companies/${company.attributes.slug}`}
                    className="link-brand text-sm"
                  >
                    Read more →
                  </Link>
                </div>
              )}

              {/* Curated By */}
              {job.attributes.curatedBy?.data && (() => {
                const curator = job.attributes.curatedBy!.data!.attributes;
                const avatarUrl = getStrapiMediaUrl(curator.avatar?.data?.attributes?.url);
                return (
                  <div className="mt-4 pt-4 border-t border-gray-200">
                    <p className="text-xs text-gray-600 mb-2">Curated by</p>
                    <div className="flex items-center gap-2">
                      {avatarUrl ? (
                        <Image
                          src={avatarUrl}
                          alt={curator.name}
                          width={32}
                          height={32}
                          className="w-8 h-8 rounded-full object-cover flex-shrink-0 border border-gray-200"
                        />
                      ) : (
                        <div className="w-8 h-8 rounded-full bg-brand-light flex items-center justify-center flex-shrink-0 text-brand font-semibold text-xs">
                          {curator.name.charAt(0).toUpperCase()}
                        </div>
                      )}
                      <p className="text-sm font-semibold text-gray-800">{curator.name}</p>
                    </div>
                    {curator.bio && (
                      <p className="text-xs text-gray-500 mt-2 leading-relaxed">{curator.bio}</p>
                    )}
                  </div>
                );
              })()}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
