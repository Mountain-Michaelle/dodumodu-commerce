// The shape of the data a product page is built from. ONE description of the contract between the server (the page-data the
// build embeds in `<script id="page-data">`, and GET /page-data/<slug>) and the storefront scripts that read it.
// Fields marked optional are the ones an older published page may simply not carry: reading code must cope with their absence
// (this is exactly how "an absent freeDeliveryStates" once became "every state pays waybill").
export interface PageData {
  product: {
    id: number | string;
    slug: string;
    name: string;
    description?: string;
    price: number;
    packageOptions?: Array<{ id: number | string; label?: string; price?: number; quantity?: number; badge?: string }>;
    seoTitle?: string;
    seoDescription?: string;
  };
  discountTiers?: Array<{ minQuantity: number; discountBps?: number; discountPercent?: number; label?: string }>;
  discountPercent?: number;
  maxOrderQuantity?: number;
  paymentRules?: { codStates: string[]; codBulkThreshold: number } | null;
  /** The server's own list of states with free delivery. ABSENT = make no delivery claim; never treat absence as "none". */
  freeDeliveryStates?: string[];
  deliveryOptions?: string[];
  images?: Array<{ r2Key: string; altText?: string }>;
  testimonials?: Array<{ r2Key: string | null; title: string; description: string; kind: "review" | "whatsapp" }>;
}
