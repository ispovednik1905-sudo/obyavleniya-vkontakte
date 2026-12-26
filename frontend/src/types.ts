export type Locale = 'ru';

export type CategoryChild = {
  code: string;
  label: string;
};

export type Category = {
  code: string;
  label: string;
  ageRating?: string;
  children: CategoryChild[];
};

export type ListingImage = {
  id: string;
  url: string;
};

export type Seller = {
  id: string;
  username: string;
  first_name: string;
  photo_url: string | null;
};

export type Listing = {
  id: number;
  title: string;
  price: number | null;
  category: { code: string; label: string };
  subcategory: { code: string; label: string } | null;
  phone: string;
  images: ListingImage[];
  is_sold: boolean;
  age_rating: string;
  created_at: string;
  seller: Seller;
};

export type ListingDetail = Listing & {
  description: string;
  status: string;
  moderation_status: string;
  moderation_reason: string | null;
};

export type ListingStatus = {
  id: number;
  status: string;
  sync_status: string;
  moderation_status: string;
  moderation_reason: string | null;
  published: boolean;
  max_published: boolean;
  scheduled_publish_at: string | null;
};

export type PublicationWindow = {
  enabled: boolean;
  start: string;
  end: string;
  timezone: string;
};

export type PublicConfig = {
  privacyVersion: string;
  categoriesVersion: string;
  vkAppId: number | null;
  maxCrosspostEnabled: boolean;
  publicationWindow?: PublicationWindow;
  serverTime?: string;
  requireGroupMembership?: boolean;
  vkGroupId?: number | null;
  vkGroupName?: string;
  vkGroupUrl?: string;
};

export type ChatPeer = {
  id: string;
  username: string;
  first_name: string;
  last_name: string;
  photo_url: string | null;
};

export type ChatListing = {
  id: number | null;
  attachmentId: number;
  title: string;
  price: number | null;
  category: string;
  status: string;
  moderationStatus: string;
  isSold: boolean;
  available: boolean;
  coverUrl: string | null;
};

export type ChatLastMessage = {
  id: number;
  senderId: string;
  body: string;
  createdAt: string;
};

export type ChatConversation = {
  id: number;
  peer: ChatPeer;
  listings: ChatListing[];
  lastMessage: ChatLastMessage | null;
  unreadCount: number;
  createdAt: string;
  updatedAt: string;
};

export type ChatMessage = {
  id: number;
  conversationId: number;
  senderId: string;
  body: string;
  createdAt: string;
  readAt: string | null;
};

export type AdminChatConversation = {
  id: number;
  participants: ChatPeer[];
  listings: ChatListing[];
  messageCount: number;
  lastMessage: ChatLastMessage | null;
  createdAt: string;
  updatedAt: string;
};

export type MembershipStatus = {
  required: boolean;
  isMember: boolean;
  checkFailed?: boolean;
  groupId: number | null;
  groupName?: string;
  groupUrl?: string;
};

export type PaginatedListings = {
  listings: Listing[];
  page: number;
  limit: number;
  total: number;
};

export type Me = {
  user: {
    id: string;
    username: string;
    first_name: string;
    last_name: string;
    photo_url: string | null;
  };
  role: AdminRole;
  membership?: MembershipStatus;
};

export type AdminRole = 'admin' | 'moderator' | null;

export type AdminMe = {
  role: AdminRole;
  vkUserId: string | null;
  via: 'token' | 'vk';
};

export type QueueStats = {
  pending: number;
  processing: number;
  done: number;
  failed: number;
};

export type AdminStats = {
  listings: Record<string, number>;
  complaints: number;
  queue: QueueStats;
  maxCrosspostEnabled: boolean;
  maxCrosspostConfigured?: boolean;
  autoModerationEnabled?: boolean;
  vkApiCallsMonth?: number;
  vkApiMonthlyLimit?: number;
};

export type AdminSettings = {
  maxCrosspost: {
    configured: boolean;
    enabled: boolean;
    tokenConfigured: boolean;
    chatId: string;
    envEnabled: boolean;
  };
  autoModeration: {
    enabled: boolean;
  };
  publicationWindow?: PublicationWindow;
};

export type VkIdStatus = {
  configured: boolean;
  connected: boolean;
  status: 'active' | 'reconnect_required' | 'disconnected' | string;
  vkUserId: string | null;
  scope: string;
  missingScopes?: string[];
  expiresAt: string | null;
  updatedAt: string | null;
  redirectUri: string;
  scopes: string;
  clientId: string;
  serviceTokenConfigured: boolean;
  revocationEnabled?: boolean;
};

export type Complaint = {
  id: number;
  listing_id: number;
  reporter_platform: string;
  reporter_id: string;
  reason: string | null;
  created_at: string;
  title: string;
  status: string;
  moderation_status: string;
};

export type AdminCategory = {
  code: string;
  label: string;
  parentCode: string | null;
  sort: number;
  enabled: boolean;
  moderationMode: 'normal' | 'strict';
  ageRating: string;
};

export type ModerationRule = {
  id: number;
  code: string;
  kind: 'term' | 'regex' | 'category';
  value: string;
  action: 'reject' | 'review';
  enabled: boolean;
  version: number;
};

export type AdminUser = {
  vkUserId: string;
  role: 'admin' | 'moderator';
  addedBy: string | null;
  createdAt: string;
};

export type AdminAction = {
  id: number;
  actor_id: string;
  action: string;
  entity: string | null;
  entity_id: string | null;
  payload: unknown;
  created_at: string;
};