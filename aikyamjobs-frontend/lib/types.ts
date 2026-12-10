import type { SkillEntry } from './skills';

export interface Job {
  id: number;
  attributes: {
    title: string;
    slug: string;
    description: string;
    excerpt?: string;
    location: string;
    jobType: 'full-time' | 'part-time' | 'contract' | 'internship' | 'fellowship';
    experienceLevel: 'entry' | 'mid' | 'senior' | 'lead';
    salary?: string;
    // Plain strings today; may grow into ESCO-shaped objects -- always read
    // through lib/skills.ts (normalizeSkills / skillLabels).
    skills?: SkillEntry[];
    impactArea?: string;
    applicationUrl?: string;
    applicationEmail?: string;
    applyMode?: 'auto' | 'external' | 'gated';
    // Injected server-side by the job controller. For gated jobs the raw
    // applicationUrl/applicationEmail are stripped from the response.
    resolvedApplyMode?: 'external' | 'gated';
    requirementChecklist?: Array<{
      id?: number;
      label: string;
      required?: boolean;
      weight?: number;
    }>;
    closingDate?: string;
    publishDate?: string;
    curatedBy?: {
      data: Staff | null;
    };
    featured: boolean;
    metaTitle?: string;
    metaDescription?: string;
    keywords?: string[];
    featureImage?: any;
    socialImage?: any;
    mindmapPdf?: any;
    createdAt: string;
    updatedAt: string;
    publishedAt: string;
    company?: {
      data: Company;
    };
    categories?: {
      data: Category[];
    };
  };
}

// Sanitized mindmap trees from GET /jobs/:slug/mindmap (see the backend's
// utils/mindmapTree.js). The raw mindmapJson fields stay private.
export interface MindmapNode {
  label: string;
  details?: string;
  children?: MindmapNode[];
}

export interface JobMindmaps {
  job: MindmapNode;
  company: MindmapNode | null;
  companyName: string | null;
}

export interface Staff {
  id: number;
  attributes: {
    name: string;
    role?: string;
    bio?: string;
    location?: string;
    profileLink?: string;
    avatar?: any;
  };
}

export interface Company {
  id: number;
  attributes: {
    name: string;
    slug: string;
    description?: string;
    excerpt?: string;
    logo?: any;
    featureImage?: any;
    socialImage?: any;
    website?: string;
    location?: string;
    size?: string;
    industry?: string;
    publishDate?: string;
    author?: string;
    featured?: boolean;
    metaTitle?: string;
    metaDescription?: string;
    createdAt: string;
    updatedAt: string;
    publishedAt: string;
    // Only populated (with a reduced field set) by getCompany().
    jobs?: {
      data: Job[];
    };
  };
}

export interface Category {
  id: number;
  attributes: {
    name: string;
    slug: string;
    description?: string;
    createdAt: string;
    updatedAt: string;
    publishedAt: string;
  };
}

export interface Blog {
  id: number;
  attributes: {
    title: string;
    slug: string;
    excerpt?: string;
    content: string;
    featuredImage?: any;
    author?: string;
    publishDate?: string;
    featured: boolean;
    tags?: string[];
    readTime?: number;
    category?: 'newsletter' | 'blog' | 'case-study' | 'story' | 'guide';
    externalLink?: string;
    createdAt: string;
    updatedAt: string;
    publishedAt: string;
  };
}

export interface CourseFieldOfStudy {
  id: number;
  attributes: {
    name: string;
    slug: string;
    createdAt: string;
    updatedAt: string;
    publishedAt: string;
  };
}

export type CourseType =
  | 'undergraduate'
  | 'postgraduate'
  | 'postgraduate-diploma'
  | 'executive-education'
  | 'certificate'
  | 'fellowship'
  | 'workshop'
  | 'webinar';

export interface CourseProvider {
  id: number;
  attributes: {
    name: string;
    slug: string;
    shortDescription?: string;
    logo?: any;
    website?: string;
    location?: string;
    admissionsEmail?: string;
    admissionsPhone?: string;
    createdAt: string;
    updatedAt: string;
    publishedAt: string;
  };
}

export interface Course {
  id: number;
  attributes: {
    title: string;
    slug: string;
    duration?: string;
    location?: string;
    mode?: 'full-time' | 'part-time' | 'online' | 'offline' | 'hybrid';
    intake?: string;
    medium?: string;
    eligibility?: string;
    importantDates?: string;
    applicationDeadline?: string;
    courseType: CourseType;
    skills?: string[];
    excerpt?: string;
    content: string;
    applicationUrl?: string;
    applicationEmail?: string;
    applicationPhone?: string;
    featureImage?: any;
    socialImage?: any;
    featured?: boolean;
    metaTitle?: string;
    metaDescription?: string;
    keywords?: string[];
    createdAt: string;
    updatedAt: string;
    publishedAt: string;
    provider?: {
      data: CourseProvider | null;
    };
    fieldOfStudy?: {
      data: CourseFieldOfStudy | null;
    };
  };
}

export interface SiteSettings {
  id: number;
  attributes: {
    siteName: string;
    siteDescription?: string;
    heroTitle: string;
    heroSubtitle?: string;
    jobsSectionTitle: string;
    jobsLayoutType: 'grid' | 'list';
    jobsGridColumns: number;
    companiesSectionTitle: string;
    companiesLayoutType: 'grid' | 'list';
    companiesGridColumns: number;
    blogsSectionTitle: string;
    blogsLayoutType: 'grid' | 'list' | 'line';
    blogsGridColumns: number;
    showJobsOnHomepage: boolean;
    showCompaniesOnHomepage: boolean;
    showBlogsOnHomepage: boolean;
    homepageJobsLimit: number;
    homepageCompaniesLimit: number;
    homepageBlogsLimit: number;
    homepageTagsLimit: number;
    primaryColor?: string;
    logo?: any;
    socialLinks?: any;
    contactEmail?: string;
    metaTitle?: string;
    metaDescription?: string;
    metaKeywords?: string;
    ogTitle?: string;
    ogDescription?: string;
    ogImage?: any;
    twitterCard?: 'summary' | 'summary_large_image';
    twitterSite?: string;
    favicon?: any;
    footerTagline?: string;
    footerCreditsLine?: string;
    footerResourceLinks?: Array<{ label: string; url: string }>;
    footerSeekerLinks?: Array<{ label: string; url: string }>;
    navLinks?: Array<{ label: string; url: string; external?: boolean }>;
  };
}

export interface Page {
  id: number;
  attributes: {
    title: string;
    slug: string;
    content: string;
    excerpt?: string;
    metaTitle?: string;
    metaDescription?: string;
    publishedAt: string;
  };
}

export interface StrapiResponse<T> {
  data: T;
  meta: {
    pagination?: {
      page: number;
      pageSize: number;
      pageCount: number;
      total: number;
    };
  };
}
