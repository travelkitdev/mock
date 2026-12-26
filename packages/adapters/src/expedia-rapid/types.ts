export interface RapidLink {
  method: "GET" | "POST" | "PUT" | "DELETE";
  href: string;
}

export interface RapidErrorField {
  name: string;
  type: "querystring" | "header" | "body" | "path";
  value?: string;
}

export interface RapidErrorBody {
  type: string;
  message: string;
  fields?: RapidErrorField[];
  errors?: Array<{ type: string; message: string; fields?: RapidErrorField[] }>;
}

export interface RapidCurrencyAmount {
  value: string;
  currency: string;
}

export interface RapidDualCurrencyAmount {
  billable_currency: RapidCurrencyAmount;
  request_currency: RapidCurrencyAmount;
}

export interface RapidNightlyCharge {
  type: "base_rate" | "tax_and_service_fee" | "extra_person_fee" | "property_fee";
  value: string;
  currency: string;
}

export interface RapidOccupancyPricing {
  nightly: RapidNightlyCharge[][];
  totals: {
    inclusive: RapidDualCurrencyAmount;
    exclusive: RapidDualCurrencyAmount;
    property_inclusive: RapidDualCurrencyAmount;
    inclusive_strikethrough?: RapidDualCurrencyAmount;
    marketing_fee?: RapidDualCurrencyAmount;
    gross_profit?: RapidDualCurrencyAmount;
    minimum_selling_price?: RapidDualCurrencyAmount;
  };
}

export interface RapidCancelPenalty {
  currency: string;
  start: string;
  end: string;
  nights?: string;
  percent?: string;
  amount?: string;
}

export interface ParsedOccupancy {
  raw: string;
  adults: number;
  childAges: number[];
}

export interface StoredPriceCheckQuote {
  token: string;
  sessionId: string;
  propertyId: string;
  roomId: string;
  roomName: string;
  rateId: string;
  bedGroupId: string;
  bedGroupDescription: string;
  refundable: boolean;
  merchantOfRecord: "expedia" | "property";
  checkin: string;
  checkout: string;
  nights: number;
  currency: string;
  countryCode: string;
  language: string;
  salesChannel: string;
  salesEnvironment: string;
  occupancies: ParsedOccupancy[];
  occupancyPricing: Record<string, RapidOccupancyPricing>;
  cancelPenalties: RapidCancelPenalty[];
  baseNightlyUsd: number;
  taxPercent: number;
  seed: number;
  createdAtMs: number;
  expiresAtMs: number;
}

export interface StoredBookToken {
  token: string;
  quote: StoredPriceCheckQuote;
  priceChanged: boolean;
  consumedByItineraryId: string | null;
  createdAtMs: number;
  expiresAtMs: number;
}

export interface StoredItineraryRoom {
  id: string;
  confirmation_id: string;
  bed_group_id: string;
  checkin: string;
  checkout: string;
  number_of_adults: number;
  child_ages: number[];
  given_name: string;
  family_name: string;
  status: "booked" | "canceled";
  smoking: boolean;
  special_request?: string;
  rate: {
    id: string;
    merchant_of_record: "expedia" | "property";
    refundable: boolean;
    cancel_penalties: RapidCancelPenalty[];
    pricing: RapidOccupancyPricing;
  };
}

export interface StoredItinerary {
  itinerary_id: string;
  retrieve_token: string;
  property_id: string;
  affiliate_reference_id: string;
  creation_date_time: string;
  email: string;
  phone?: {
    country_code: string;
    area_code?: string;
    number: string;
  };
  billing_contact?: {
    given_name: string;
    family_name: string;
    address?: {
      line_1?: string;
      city?: string;
      country_code?: string;
      postal_code?: string;
    };
  };
  hold: boolean;
  rooms: StoredItineraryRoom[];
  currency: string;
  payload_hash?: string;
}
