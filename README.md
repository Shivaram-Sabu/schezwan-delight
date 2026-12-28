# Schezwan Delight — Restaurant POS & QR Table-Ordering System

A full-stack restaurant Point of Sale (POS) and digital table-ordering platform built with **React Native**, **Expo**, **TypeScript**, and **Firebase**. The system connects a mobile-first QR menu web app for dine-in customers with a cross-platform owner dashboard supporting Android APK deployment, web access for iOS, real-time order synchronization, direct Bluetooth thermal printing, and sales reporting.

> **Privacy Note:** Live deployment URLs, menu datasets, receipts, and operational sales records are intentionally omitted from this public repository to protect active business operations.

---

## Architecture Overview

```text
┌───────────────────────────┐
│   Customer QR Web App     │  (customer-app · Vercel)
│   Table-linked mobile UI  │
└─────────────┬─────────────┘
              │  Submit orders & kitchen notes
              ▼
┌───────────────────────────┐
│   Firebase Cloud          │
│   Firestore (Real-time)   │  Collections: orders, counters, menu
└─────────────┬─────────────┘
              │  onSnapshot live listeners
              ▼
┌───────────────────────────┐
│   Owner POS & Dashboard   │  (owner-app · Android APK & Web PWA)
│   Queue · Billing · Stats │
└───────┬───────────┬───────┘
        │           │
        │ Android   │ Web (iOS / Desktop)
        ▼           ▼
  AT POS HOP-H58    58mm HTML
  58mm Bluetooth    Print Preview
  ESC/POS Printer   Fallback
```

---

## Key Features

### Customer App (`customer-app`)
- Mobile-first QR menu designed for quick table-side browsing and order placement.
- Python utility (`generate_qrs.py`) to generate table-specific QR codes linking diners directly to the menu.
- Responsive branding and app icons prepared for web and mobile browser viewing.

### Owner POS & Dashboard (`owner-app`)
- **Owner Authentication & Access Control:** Firebase Email/Password login-only flow (`OwnerLoginScreen.tsx`) with persistent sessions (`AsyncStorage` via `firebase/auth/react-native` on Android/iOS, default browser persistence on web), an auth-gated Expo Router stack (`_layout.tsx`) that prevents Firestore `onSnapshot` listeners from attaching before sign-in, and a header Sign Out control with confirmation.
- **Live Order Queue:** Real-time Firestore listener (`onSnapshot`) syncing incoming dine-in orders directly to the kitchen/counter screen.
- **Daily-Resetting Sequential Bill Numbers:** Automatic bill sequence tracking backed by Firestore counter documents (`counters/bill_YYYY-MM-DD`).
- **Bluetooth 58mm Thermal Printing (Android):** Direct ESC/POS printing to an **AT POS HOP-H58** printer via `react-native-bluetooth-classic` and a custom Expo config plugin (`plugins/withBluetoothPermissions.js`).
  - Supports customer bills, priced Kitchen Order Tickets (KOT) with item subtotals, `TOTAL`, and special instructions.
  - Falls back to a formatted 58mm HTML print preview on web browsers (including iOS Safari, where direct Web Bluetooth access to hardware thermal printers is unavailable).
- **Sales Analytics & Historical Lookup:**
  - **Top 3 Selling Items** highlight across *Today*, *This Week*, and *This Month* views.
  - **History** screen with *Day* / *Week* / *Month* switching, a calendar grid with Mon–Sun week highlighting, and a 12-month year-navigable picker marking periods with completed orders.
  - **Item-Wise Sales** lookup featuring search, sorting (*Qty*, *Revenue*, *A–Z*), a bounded 3-row scrollable list (`nestedScrollEnabled`), and expandable day-by-day (Week/Month) or bill-by-bill (Day) drill-downs.
- **Excel Export (`.xlsx`):** Multi-sheet sales workbook export powered by SheetJS (`xlsx`), preserving the complete uncapped item list for any selected Day, Week, or Month.

---

## Engineering Highlight: Centering Raster Logos on 58mm ESC/POS Printers

Some budget 58mm Bluetooth thermal printers—including the **AT POS HOP-H58**—ignore standard ESC/POS alignment commands (`ESC a 1`) when rendering `GS v 0` raster bit images, forcing logos hard-left on the receipt paper.

**Workaround implemented:**
1. `owner-app/scripts/generate_logo_bitmap.py` converts the brand monogram into a 1-bit monochrome raster bitmap and saves the packed byte matrix to `owner-app/src/utils/logoBitmap.ts` (plus a visual check image at `assets/logo-thermal-preview.png`).
2. `owner-app/src/utils/escpos.ts` prepends left-padding zero bytes directly to each raster row so the logo prints centered on 58mm paper regardless of printer firmware alignment quirks.

---

## Repository Structure

```text
schezwan-delight/
├── customer-app/
│   ├── app.json
│   ├── assets/
│   │   ├── adaptive-icon.png
│   │   ├── logo.png
│   │   ├── logo-transparent.png
│   │   └── images/                # favicon, icon, splash-icon
│   ├── generate_qrs.py            # Table QR code generator
│   └── src/app/index.tsx          # Mobile-first QR menu UI
└── owner-app/
    ├── app.json
    ├── firebase.json
    ├── firebaseConfig.ts          # Firebase app, Firestore cache & persistent Auth
    ├── package.json
    ├── tsconfig.json
    ├── assets/                    # App icons & thermal logo preview
    ├── plugins/
    │   └── withBluetoothPermissions.js
    ├── scripts/
    │   └── generate_logo_bitmap.py
    └── src/
        ├── app/
        │   ├── _layout.tsx        # Auth-gated Expo Router stack
        │   ├── index.tsx          # Live order queue, Sign Out & POS home
        │   ├── analytics.tsx      # Real-time KPIs & Top 3 view
        │   ├── history.tsx        # Calendar, Item-Wise Sales & exports
        │   └── printer.tsx        # Bluetooth printer pairing & test slip
        ├── components/
        │   └── OwnerLoginScreen.tsx # Login-only Email/Password auth screen
        └── utils/
            ├── billCounter.ts     # Sequential daily bill counter logic
            ├── escpos.ts          # ESC/POS command & raster builder
            ├── exportSalesExcel.ts# SheetJS (.xlsx) workbook generator
            ├── logoBitmap.ts      # Packed 1-bit monochrome logo bytes
            ├── salesUtils.ts      # Aggregation & breakdown helpers
            └── thermalPrinter.ts  # Bluetooth + web print fallback bridge
```

---

## Tech Stack

| Layer | Technologies |
| :--- | :--- |
| **Frontend / Mobile** | React Native, Expo, Expo Router, TypeScript |
| **Backend & Database** | Firebase Cloud Firestore (real-time listeners), Firebase Authentication (Email/Password), UID-allowlisted Firestore security rules, AsyncStorage (native session persistence) |
| **Hosting & Builds** | Vercel (`customer-app`), Firebase Hosting (`owner-app` web), Expo EAS Build (Android APK) |
| **Hardware Printing** | `react-native-bluetooth-classic`, custom ESC/POS raster & ticket builder |
| **Exports & Utilities** | SheetJS (`xlsx`), Python (QR & 1-bit bitmap generators) |

---

## Local Setup

### Prerequisites
- Node.js (LTS) and npm
- A Firebase project with **Cloud Firestore** and **Email/Password Authentication** enabled (create authorized owner user accounts in Firebase Console → Authentication → Users)
- Python 3 (optional, for regenerating QR codes or the thermal logo bitmap)
- Android device paired with a 58mm Bluetooth ESC/POS printer (optional, for physical printing)

### 0. Recreate Local Firestore Rules *(After Cloning)*

`owner-app/firestore.rules` is intentionally gitignored so owner Firebase Auth UIDs are never committed to the public repository. After cloning, recreate `owner-app/firestore.rules` locally with your own Firebase Auth UID(s) in `isOwner()`, then deploy the rules from `owner-app/`:

```bash
cd owner-app
npx firebase-tools deploy --only firestore:rules
```

### 1. Run `owner-app` (Web Preview)

```bash
cd owner-app
npm install
npx expo start --web -c
```

### 2. Build & Deploy `owner-app`

```bash
# Export web bundle and deploy to Firebase Hosting
npx expo export -p web
npx firebase-tools deploy --only hosting

# Build standalone Android APK (required for direct Bluetooth printing)
npx eas-cli build --platform android --profile preview
```

### 3. Run `customer-app`

```bash
cd customer-app
npm install
npx expo start --web
```

---

## Team

- **Shivaram Sabu** — Developer ([@Shivaram-Sabu](https://github.com/Shivaram-Sabu))
- **Bhoomi Kharatmol** — Co-developer

---

## Security & Deployment Considerations

- **Owner Authentication:** `owner-app` enforces Firebase Email/Password sign-in (login-only, no public registration) with persistent sessions (`AsyncStorage` on Android/iOS, default browser persistence on web) and a confirmation-guarded Sign Out control.
- **Auth-Gated Listeners:** `owner-app/src/app/_layout.tsx` renders `OwnerLoginScreen` instead of the navigation stack while unauthenticated, ensuring no Firestore `onSnapshot` listeners attach until an authorized session is active.
- **UID-Allowlisted Firestore Rules:** Operational data is locked down by explicit Firebase Auth UID allowlisting (`request.auth != null && request.auth.uid in [...]`) rather than bare `request.auth != null`:
  - `menu/{itemId}`: public read (for the QR menu), owner-only write.
  - `orders/{orderId}`: owner-only read, update, and delete; public `create` is allowed strictly when matching the schema-validated `PENDING` order payload sent by `customer-app` (no public `get` or `list`).
  - `counters/{counterId}`: owner-only read and write (used solely by `owner-app` billing).
  - Default deny rule blocks all other paths.
- **Local Rules File:** `owner-app/firestore.rules` stays excluded via `.gitignore` so live owner UIDs remain private; recreate it locally from the Firebase Console **Rules** tab (or with your own UIDs) before deploying rules from a fresh clone.
- **Optional Abuse Hardening:** If spam `PENDING` order submissions ever occur on a public QR deployment, consider enabling Firebase App Check or server-side rate limiting.