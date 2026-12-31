# ISSUE-LOG

OMSKing issue history. Issues kisi bhi area ke ho sakte hain: API, frontend, admin panel, print labels, database, deploy, images, mappings, auth, orders. Fix se pehle yeh file padho. Har fix ke baad nayi entry yahan append karo. Purani entry mat hatao.

Same ya similar issue 2nd time aaye to `RECURRING` likho, recurrence count badhao, aur pehle yeh nikalo ki issue kyun wapas aaya.

## 2026-12-30 — Shared SKU ne do products ko ek master par mila diya

- Date: 2026-12-30
- Area / component: catalog mappings, master SKU, order images, barcodes
- Symptom: Order par galat product photo aur barcode. `71871-LEH` par Premium Gaji `LEH-Ban1` ki jagah Banarasi hanger photo aur barcode `40008797` dikh raha tha.
- Root cause: Shopify SKU `LEH-Ban1` aur `LEH-BAN1` case-insensitive match karke ek hi master SKU par merge ho gaye. Order us shared master ki photo aur barcode utha raha tha.
- Files changed: `apps/backend/src/services/catalogMapping.service.js`, `apps/backend/src/lib/catalogImages.js`, `apps/backend/src/controllers/orders.controller.js`, `apps/backend/src/services/orderReserve.service.js`, `apps/backend/src/lib/orderDto.js`, `apps/backend/src/models/Order.js`, `apps/backend/tests/sharedSkuProducts.test.js`
- Recurrence count: 1
- Previous fix: none
- Flag: first occurrence
- Affected records: order `71871-LEH`; SKUs `LEH-Ban1`, `LEH-BAN1`; local catalog mein 60 case-insensitive Shopify SKU clashes aur 13 orders. Gaji barcode `11021405`, Banarasi barcode `40008797`.
- Fix applied: Same channel par alag product ka same SKU ab alag master leta hai. Pehle se merged listings split hoti hain, jaise `LEH-BAN1-2`. Order line title match karke sahi master, photo, aur barcode rakhti hai. Live deploy ho chuka hai.
- Match: new issue.

## 2026-12-30 — LEH-KDC-1 par black cotton-silk photo

- Date: 2026-12-30
- Area / component: order images, catalog image paint, Shopify/Amazon mappings
- Symptom: Kuch orders par product photo galat. Screenshot wale order par `LEH-KDC-1` ki jagah black cotton-silk suit dikh raha tha. Sahi photo pink Kota Doria hai. Isi screenshot par `LEH-KDC-10` ki photo pehle se sahi thi.
- Root cause: `LEH-KDC-1` Shopify aur Amazon dono par hai, aur dono ki photo alag hai. Paint logic ne is SKU ko ambiguous maan liya aur product title se photo uthayi. Saved product photo `premium-handloom-cotton-silk-suit-black` thi, SKU ki Shopify photo `...kota-doria...462116.jpg` thi.
- Files changed: `apps/backend/src/lib/catalogImages.js`, `apps/backend/tests/orderChannelPhotos.test.js`
- Recurrence count: 1
- Previous fix: partial. Shared-SKU fix ne alag products ka master alag kiya, lekin channel photo clash aur galat product-title photo band nahi ki.
- Flag: first occurrence of this channel-photo cause
- Affected records: screenshot order (order number crop mein nahi tha); SKU `LEH-KDC-1`, barcode `38359901`; local check order `67664-LEH`. Same title: `Leheriya Exclusive Premium Quality Kota Doria Block Printed Salwar Suit`. Local catalog mein 1029 SKUs par Shopify/Amazon photo clash, 1483 order lines.
- Fix applied: Same master par channel photo alag ho to SKU ambiguous nahi maana jata. Order line apni Shopify SKU photo rakhti hai. Product-level galat photo title lookup se order par nahi aati. Local verified; live deploy nahi hua.
- Match: variation of the shared-SKU photo issue. Pehle do alag products ek SKU/master share kar rahe the. Is baar SKU aur barcode sahi the, lekin Amazon photo aur galat saved product photo ki wajah se order title wali photo dikha raha tha.

## 2026-12-30 — 71958-LEH / LEHLC56 par bandhej dupatta photo

- Date: 2026-12-30
- Area / component: order images, catalog image paint, Shopify/Amazon mappings
- Symptom: Order `71958-LEH` par `LEHLC56` ki photo galat. Lucknow Chikankari suit ki jagah pink/yellow/green bandhej dupatta dikh raha tha.
- Root cause: Wahi channel-photo clash. `LEHLC56` Shopify aur Amazon par alag photo ke saath mapped hai, isliye SKU ambiguous ban gaya. Title lookup ne product ki saved photo `pure-modal-silk-bandhej-dupatta-3379524.jpg` dikha di. Sahi Shopify photo red chikankari suit `...dupatta-873643.jpg` hai.
- Files changed: `apps/backend/src/lib/catalogImages.js`, `apps/backend/tests/orderChannelPhotos.test.js`
- Recurrence count: 1
- Previous fix: partial. Shared-SKU fix ke baad bhi yeh alag image path khula reh gaya.
- Flag: first occurrence of this channel-photo cause
- Affected records: `71958-LEH`, OMS ref `SHP-19361148403805`; SKU `LEHLC56`, barcode `54389597`; product `3 pc Lucknow Chikankari Hand Embroidery Chiffon Georgette Unstitched Salwar Suit with Georgette Dupatta`. Local same-SKU order `SHP-7700002930781`.
- Fix applied: Same `catalogImages.js` fix. Ambiguous tab hi jab ek SKU ek se zyada master par ho. `LEHLC56` ab apni Shopify listing photo dikhata hai. Local verified; live deploy nahi hua.
- Match: same issue as `LEH-KDC-1`, same din, same root cause. Fark sirf SKU, product, aur galat photo ka hai: wahan black cotton-silk, yahan bandhej dupatta. Dono mein barcode sahi tha, photo galat.

## 2026-12-30 — Orders search har keystroke par full-page loading

- Date: 2026-12-30
- Area / component: admin orders list search
- Symptom: Orders search input mein type ya tap karte hi loading state aa jata tha. Search laggy aur broken lagta tha.
- Root cause: Search 300ms debounce ke baad `query` badalta tha, lekin `loadOrders` hard-load karta tha: list clear aur `Loading orders...` poora page replace. Search box unmount ho jata tha, isliye har pause par focus toot jata tha.
- Files changed: `apps/admin/src/pages/admin/OrdersPage.jsx`, `apps/admin/src/pages/admin/OrdersPage.test.js`
- Affected orders / SKUs / entities: N/A — orders list search, koi ek order nahi
- Recurrence count: 1
- Previous-fix completeness: none
- Difference from prior occurrence: N/A
- Flag: first occurrence
- Fix applied: Search 400ms debounce ke baad soft reload karta hai. Purani rows screen par rehti hain. Search box ke andar chhota spinner dikhta hai. Filter aur channel click pehle jaise hard-load karte hain. Local verified; live deploy nahi hua.
- Match: new issue. Log mein pehle koi search-loading entry nahi thi. Photo issues se alag area aur alag symptom hai.

## 2026-12-30 — Live OMSKing API 502, backend stopped

- Date: 2026-12-30
- Area / component: live VPS, PM2, OMSKing API
- Symptom: Admin page 200 de raha tha, lekin API `https://omskingapi.codersalpha.com/api/v1/health` 502 Bad Gateway de raha tha. Local port 5005 band tha.
- Root cause: `omsking-backend` PM2 mein stopped tha. PM2 log ke mutabik 2026-12-30 08:08:34 UTC par process ko SIGINT se stop kiya gaya, crash nahi. Mongo aur nginx active the.
- Files changed: none
- Affected orders / SKUs / entities: N/A — poori live API
- Recurrence count: 1
- Previous-fix completeness: none
- Difference from prior occurrence: N/A
- Flag: first occurrence
- Fix applied: Sirf `omsking-backend` start kiya. Health `running`, Mongo `connected`. Public API 200. Baaki stopped apps, Mongo, aur nginx nahi chhede.
- Match: new issue. Photo aur search issues se alag. API process band tha.

## 2026-12-30 — Live API 502 dobara, backend start ke 23 second baad stop

- Date: 2026-12-30
- Area / component: live VPS, PM2, OMSKing API, admin Orders page
- Symptom: Orders page par Network Error aur No orders found. Counts 7245 dikh rahe the, list khali thi. Public health phir 502.
- Root cause: Pehla start process ko online le aaya, lekin PM2 log ke mutabik 08:20:47 UTC par `omsking-backend` ko phir SIGINT se stop kiya gaya. Crash nahi. Root console `pts/0` 08:02 UTC se khula tha. Stop command kisne chalayi, yeh log mein naam ke saath nahi mila. Sirf start karna isliye kaafi nahi tha.
- Files changed: none
- Affected orders / SKUs / entities: N/A — live Orders page aur API
- Recurrence count: 2
- Previous-fix completeness: partial. Pehla start API ko wapas laya, lekin 23 second baad process phir stop ho gaya.
- Difference from prior occurrence: Pehli baar process pehle se stopped mila. Is baar start ke baad dobara stop hua, aur admin par Network Error ke saath purane counts dikhe.
- Flag: RECURRING
- Why previous fix failed: Start ne sirf us waqt process chalu kiya. Uske baad kisi ne `pm2 stop` jaisa SIGINT bheja, isliye API phir band ho gayi.
- Structural fix: Process ko start karke 35 second tak dekha. Is baar woh online raha. Agar phir stop ho, root console ya jo `pm2 stop omsking-backend` chala raha hai use rokna hoga. App crash fix nahi hai.
- Fix applied: `omsking-backend` dubara start kiya. 39 second baad bhi online, local health 200. Public health check ke baad confirm.
- Match: recurring. Wahi band API, lekin is baar start ke turant baad dobara stop.

## 2026-12-30 — Live API 502 teesri baar, process PM2 se delete

- Date: 2026-12-30
- Area / component: live VPS, PM2, OMSKing API
- Symptom: Public health phir 502. Local port 5005 band.
- Root cause: 08:40:40 UTC par `omsking-backend` ko SIGINT se stop kiya gaya. Uske baad process PM2 list se hat gaya, isliye `pm2 start omsking-backend` ne "Script not found" diya. Root console `pts/0` 08:38 UTC par dubara login hua, stop 2 minute baad hua. Crash nahi.
- Files changed: none
- Affected orders / SKUs / entities: N/A — poori live API
- Recurrence count: 3
- Previous-fix completeness: partial. Start process ko wapas laya, lekin baad mein stop aur phir PM2 se delete ho gaya.
- Difference from prior occurrence: Pehle process stopped list mein rehta tha. Is baar process PM2 se hi gayab tha.
- Flag: RECURRING
- Why previous fix failed: Sirf start karna us process ko wapas nahi lata jo PM2 list se delete ho chuka ho. Aur start ke baad bhi koi process ko stop kar raha hai.
- Structural fix: Backend ko usi path se dubara PM2 mein start kiya: `apps/backend/src/server.js`, naam `omsking-backend`, phir `pm2 save`. Jab tak server par koi `pm2 stop` ya delete chala raha hai, yeh phir gir sakta hai.
- Fix applied: Process restore kiya. Local health running, Mongo connected.
- Match: recurring. Wahi 502, lekin is baar process delete ho chuka tha.

## 2026-12-30 — Staff role ke paas Dashboard aur setup/admin menus

- Date: 2026-12-30
- Area / component: Users & Roles, role permissions, sidebar, route guard, settings APIs
- Symptom: Shop staff ko Dashboard aur Setup/Admin screens nahi dikhne chahiye. Roles list mein Staff naam ka role hi nahi tha. Channels, Integrations, Webhooks, Notifications, Subscription, Settings, Users & Roles, Audit Logs, Authentication, UI Showcase aur Setup guide owner ke paas the, aur staff ke liye alag band role nahi tha.
- Root cause: Tenant roles mein `staff` code seed nahi hota tha. Jo roles the, unme se Operations wagairah ke paas `dashboard.view` tha. Setup aur admin screens `settings.manage` aur `users.manage` se khulti hain. Naya company banate waqt bhi Staff role create nahi hota tha.
- Files changed: `packages/shared/src/constants/roles.js`, `packages/shared/src/constants/permissions.js`, `apps/admin/src/constants/roles.js`, `apps/admin/src/constants/permissions.js`, `apps/admin/src/pages/admin/UsersRolesPage.jsx`, `apps/admin/src/lib/routeAccess.test.js`, `apps/backend/src/services/permissionRollout.service.js`, `apps/backend/src/controllers/roles.controller.js`, `apps/backend/src/controllers/users.controller.js`, `apps/backend/tests/staffRoleAccess.test.js`, `ISSUE-LOG.md`
- Affected orders / SKUs / entities: N/A — tenant roles aur user access
- Recurrence count: 1
- Previous-fix completeness: none
- Difference from prior occurrence: N/A
- Flag: first occurrence
- Fix applied: Staff role add kiya. Default mein orders, packing, shipping, returns, inventory view aur customers view hain. Dashboard, settings aur users access nahi. Purani company par Roles khulte hi Staff role ban jata hai. Owner bhi Staff ko yeh teen access nahi de sakta. Staff login Orders par jata hai, aur seedha URL Orders par wapas bhejta hai. Local check kiya, deploy nahi.
- Match: new issue.

## 2026-12-30 — Users & Roles check mein platform tenant par Staff role

- Date: 2026-12-30
- Area / component: Users & Roles, Staff role backfill, platform tenant
- Symptom: Users & Roles aur purane roles check karte waqt Leheriya aur Surat Silks ke roles theek the. Platform tenant `omsking-platform` par bhi Staff role ban gaya tha, jabki wahan merchant packing role nahi hona chahiye.
- Root cause: Staff role backfill har tenant par chal raha tha. Platform tenant `kind: platform` hai, merchant nahi. Pichhla Staff fix sirf merchant company dekhta tha, platform tenant skip nahi karta tha.
- Files changed: `apps/backend/src/services/permissionRollout.service.js`, `apps/backend/tests/staffRoleAccess.test.js`, `ISSUE-LOG.md`
- Affected orders / SKUs / entities: N/A — local platform tenant role `staff`
- Recurrence count: 2
- Previous-fix completeness: partial. Merchant Staff role ban gaya aur uske permissions sahi the, lekin backfill platform tenant par bhi Staff bana diya.
- Difference from prior occurrence: Pehli baar Staff role merchant Users & Roles mein missing tha. Is baar Staff merchant par sahi tha, lekin platform tenant par galat ban gaya.
- Flag: RECURRING
- Why previous fix failed: `ensureStaffRoles` ne saare tenants par Staff role bana diya, platform tenant ko alag nahi kiya.
- Structural fix: Staff role sirf merchant tenant par banta hai. Platform tenant par pada unused Staff role hata diya jata hai, agar kisi user ko woh role assign nahi hai.
- Fix applied: Local API restart ke baad platform tenant par Staff role nahi raha. Leheriya aur Surat Silks par Staff role aur purane roles waise hi hain. Deploy nahi.
- Match: recurring. Staff role kaam ka hissa, lekin is baar platform tenant par galat role.

## 2026-12-30 — Myntra label aur invoice OMSKing format mein ban rahe the

- Date: 2026-12-30
- Area / component: Myntra Print Label, GST invoice, Amazon/Myntra label-invoice API
- Symptom: Myntra Print Label OMSKing ka apna 4×6 label aur tax invoice bana raha tha. Myntra ka GSTIN alag hai (`07ACCPD9873C1ZP`), isliye shop invoice galat GST par ban sakti thi. Label bhi Myntra portal wala PDF nahi tha.
- Root cause: `openMyntraLabelAndInvoice` `/orders/:id/label-invoice` call karta tha, aur backend Myntra ke liye Shopify jaisa HTML label + invoice banata tha. Portal PDF fetch pehle se maujood tha, lekin Print Label usko use nahi karta tha.
- Files changed: `apps/admin/src/lib/channelOrders.js`, `apps/admin/src/pages/admin/OrdersPage.jsx`, `apps/admin/src/pages/admin/ShippingPage.jsx`, `apps/admin/src/pages/admin/OrderDetailPage.jsx`, `apps/admin/src/pages/admin/GstInvoicePage.jsx`, `apps/backend/src/controllers/orders.controller.js`, `apps/backend/src/controllers/myntra.controller.js`, `apps/backend/src/routes/v1/integrations.routes.js`, `apps/backend/src/lib/mergePdf.js`, `apps/backend/package.json`, `pnpm-lock.yaml`, `apps/backend/tests/myntraPortalDocuments.test.js`, `apps/backend/tests/shopifyFulfill.test.js`, `apps/admin/src/lib/channelOrders.test.js`, `apps/admin/src/lib/channelInvoice.test.js`, `apps/admin/src/pages/admin/OrdersPage.test.js`, `apps/admin/src/pages/admin/OrderDetailPage.test.js`, `ISSUE-LOG.md`
- Affected orders / SKUs / entities: Leheriya local Myntra orders 390, packet wale 364. Check kiye: `MYN-100326565624`, `MYN-100326691137`. Amazon Easy Ship label pehle se marketplace PDF hai.
- Recurrence count: 1
- Previous-fix completeness: none
- Difference from prior occurrence: N/A
- Fix applied: Print Label ab Myntra ka label PDF aur Myntra ka invoice PDF print karta hai. GST Invoice Myntra portal invoice kholta hai. `/label-invoice` Myntra aur Amazon dono par OMSKing label banana band karta hai. Local check kiya, live Myntra document download nahi kiya, deploy nahi.
- Match: new issue.

## 2026-12-30 — Live Myntra Print Label par pdf-lib missing

- Date: 2026-12-30
- Area / component: live VPS deploy, Myntra Print Label, pdf-lib
- Symptom: Live order `MYN-100586752796` par Print Label ke baad error aaya: `Cannot find module 'pdf-lib'`. Label aur invoice print nahi hue.
- Root cause: Myntra label aur invoice PDF jodne ke liye `pdf-lib` chahiye. Live deploy par `pnpm install --frozen-lockfile` ne poocha "modules directories will be removed and reinstalled from scratch" aur install poora nahi hua. Code `71cfed3` aa gaya, lekin `pdf-lib` `node_modules` mein nahi aaya. Health check phir bhi pass ho gaya, kyunki API start ke liye yeh package nahi chahiye.
- Files changed: `.github/workflows/deploy-backend.yml`, `apps/backend/tests/deployInstall.test.js`, `ISSUE-LOG.md`
- Affected orders / SKUs / entities: live Myntra order `MYN-100586752796`. Wahi missing package har Myntra Print Label par invoice ke saath fail karta.
- Recurrence count: 2
- Previous-fix completeness: partial. Portal PDF print code live aa gaya, lekin naya package install nahi hua, isliye Print Label error de raha tha.
- Difference from prior occurrence: Pehle OMSKing apna label bana raha tha. Is baar portal print code live tha, lekin `pdf-lib` missing hone se print ruk gaya.
- Flag: RECURRING
- Why previous fix failed: Deploy ne package install ka prompt skip/abort kar diya, aur restart se pehle `pdf-lib` load check nahi kiya.
- Structural fix: Deploy `CI=true pnpm install --frozen-lockfile` chalata hai, aur `pdf-lib` load na ho to restart se pehle fail hota hai.
- Fix applied: Live server par `pdf-lib` install kiya. Backend se package load hota hai. Public health 200. Live Myntra label dubara print nahi kiya. Deploy workflow ka fix local hai, commit nahi.
- Match: recurring. Wahi Myntra print, lekin is baar missing package.

## 2026-12-30 — Live deploy pdf-lib check galat folder se chala

- Date: 2026-12-30
- Area / component: live VPS deploy, pdf-lib check
- Symptom: Deploy fix live karte waqt backend deploy fail hua. Log: `Cannot find module 'pdf-lib'`. API 200 rahi, kyunki restart se pehle check fail ho gaya.
- Root cause: `pdf-lib` backend dependency hai. pnpm use `apps/backend/node_modules` mein rakhta hai, repo root par nahi. Naya check `node -e "require('pdf-lib')"` repo root se chala, isliye package hone ke baad bhi deploy ruk gaya.
- Files changed: `.github/workflows/deploy-backend.yml`, `apps/backend/tests/deployInstall.test.js`, `ISSUE-LOG.md`
- Affected orders / SKUs / entities: N/A — live API chalti rahi, restart nahi hua
- Recurrence count: 3
- Previous-fix completeness: partial. `CI=true` install chal gaya aur `pdf-lib` backend folder se load hota tha, lekin check root folder se tha.
- Difference from prior occurrence: Pehle package install hi nahi hua. Is baar package install ho gaya, lekin check galat folder se fail hua.
- Flag: RECURRING
- Why previous fix failed: Check ne yeh nahi dekha ki backend `apps/backend` se start hota hai.
- Structural fix: Deploy `apps/backend` mein jaakar `pdf-lib` load karta hai, phir repo root par wapas aata hai.
- Fix applied: Check ka folder theek kiya. Live deploy iske baad.
- Match: recurring. Wahi pdf-lib deploy, lekin is baar check ka folder galat tha.

## 2026-12-30 — Myntra invoice print ho rahi thi, label nahi aa raha tha

- Date: 2026-12-30
- Area / component: Myntra Print Label, `/orders/:id/label-invoice`
- Symptom: GST / Myntra invoice khul rahi thi. Print Label par label nahi aa raha tha. Live warehouse clicks `POST /orders/MYN-.../label-invoice` par 400 de rahe the. Invoice `GET .../packets/.../invoice` 200 aa raha tha.
- Root cause: Pichhla fix Print Label ko print-pack par le gaya, aur `/label-invoice` ko Myntra ke liye 400 kar diya. Live browser ab bhi purana Print Label chala raha hai, jo seedha `label-invoice` post karta hai. Invoice alag route se aa gayi, label wahi 400 par ruk gaya. Myntra se label PDF manga hi nahi gaya.
- Files changed: `apps/backend/src/controllers/orders.controller.js`, `apps/backend/tests/myntraPortalDocuments.test.js`, `apps/backend/tests/shopifyFulfill.test.js`, `ISSUE-LOG.md`
- Affected orders / SKUs / entities: live Myntra orders `MYN-100586861213`, `MYN-100586752796`, `MYN-100586738699`, `MYN-100587003282`. Invoice packets `1000313214918`, `1000313302408`. Wahi 400 har Myntra `label-invoice` click par.
- Recurrence count: 4
- Previous-fix completeness: partial. OMSKing apna label banana band ho gaya, invoice portal se aa gayi, lekin purana Print Label request 400 par fail ho raha tha.
- Difference from prior occurrence: Pehle `pdf-lib` missing tha ya deploy check galat folder se tha. Is baar invoice 200 hai, aur label isliye nahi aaya kyunki `label-invoice` Myntra par refuse ho raha tha.
- Flag: RECURRING
- Why previous fix failed: Fix ne purane Print Label ke request ko portal PDF dekar jawab dene ke bajaye refuse kar diya. Live screen wahi request bhejti rahi.
- Structural fix: Myntra packet wale order par `label-invoice` Myntra ka label PDF aur invoice PDF jodkar wahi print HTML deta hai jo purani screen kholti hai. OMSKing label nahi banta. Packet na ho to 400, koi banaya hua label nahi.
- Fix applied: Local test mein do Myntra orders ka label-invoice portal PDF ke 2 pages laata hai. Packet ke bina OMS label nahi banta. Live deploy nahi kiya, live Myntra document download nahi kiya.
- Match: recurring. Wahi Myntra print, lekin is baar invoice aa rahi thi aur label 400 par ruk raha tha.

## 2026-12-30 — Products par Offline aur Virtual stock 0-0 dikh raha tha

- Date: 2026-12-30
- Area / component: Products catalog, Shopify catalog pull, Offline WH-001, Virtual WH-002
- Symptom: Products page par Offline aur Virtual dono 0 dikh rahe the. Screenshot ke SKU `LEHE3099`, `LEHE3098`, `LEHE3097` par bhi 0-0 tha. Purane SKU jin ke inventory rows pehle se the, unka stock dikh raha tha.
- Root cause: Shopify catalog pull mapping ke baad ruk jata tha, location stock OMS warehouse mein nahi likhta tha. Leheriya ki inventory authority Shopify hai, isliye opening-stock import 403 deta hai. Shopify-master sync sirf Location A padhta tha, Virtual WH-002 nahi.
- Files changed: `apps/backend/src/services/catalogPull.service.js`, `apps/backend/src/services/inventoryPush.service.js`, `apps/backend/src/services/jobQueue.service.js`, `apps/backend/tests/catalogStockPull.test.js`, `apps/backend/tests/inventoryPush.test.js`, `ISSUE-LOG.md`
- Affected orders / SKUs / entities: Local Leheriya. Check kiye `LEHE3099` Offline 1 Virtual 0, `LEHE3098` Offline 1 Virtual 0, `LEH-KDS467` Offline 0 Virtual 1000. Products page 1 ke 52 variants mein koi 0-0 nahi raha. 34 Myntra-only masters ka Shopify listing nahi hai, un par Shopify stock nahi aaya.
- Recurrence count: 1
- Previous-fix completeness: none
- Difference from prior occurrence: N/A
- Fix applied: Catalog pull ke baad Shopify master tenant dono mapped locations ka on-hand padhkar WH-001 aur WH-002 likhta hai. Local Leheriya par wohi pull chalaya. Products page aur API dono par stock dikha. Tests 22/22. Deploy nahi.
- Match: new issue.

## 2026-12-30 — Live API 502 chauthi baar, omsking-backend PM2 se hata

- Date: 2026-12-30
- Area / component: live VPS, PM2, OMSKing API
- Symptom: Admin page 200 de raha tha, lekin `https://omskingapi.codersalpha.com/api/v1/health` aur login 502 Bad Gateway de rahe the. Port 5005 band tha.
- Root cause: 13:01:34 UTC par `omsking-backend` ko SIGINT se stop kiya gaya, crash nahi. Root history mein `pm2 stop omsking-backend`, `pm2 delete 0`, aur `pm2 save` hai. Save ke baad dump mein `omsking-backend` nahi raha. Root console `pts/0` 12:42 UTC se khula tha. Mongo aur nginx active the.
- Files changed: `ISSUE-LOG.md`
- Affected orders / SKUs / entities: N/A — poori live API
- Recurrence count: 4
- Previous-fix completeness: partial. Pichhla start aur `pm2 save` process ko wapas laya, lekin baad mein stop, delete, aur save ne use list aur dump dono se hata diya.
- Difference from prior occurrence: Teesri baar process delete ke baad `pm2 start omsking-backend` "Script not found" deta tha. Is baar bhi process list mein nahi tha, aur dump mein bhi naam nahi bacha.
- Flag: RECURRING
- Why previous fix failed: `pm2 save` sirf us waqt ki list rakhta hai. Uske baad root console ne process stop aur delete karke dubara save kiya, isliye API band reh gayi.
- Structural fix: `omsking-backend` ko usi path se dubara start kiya aur `pm2 save` kiya. Jab tak server par koi `pm2 stop` ya `pm2 delete` chala raha hai, yeh phir gir sakta hai. App crash fix nahi hai.
- Fix applied: Sirf `omsking-backend` start kiya. 60 second baad online, restarts 0. Local aur public health 200, Mongo connected, port 5005. Baaki stopped apps, Mongo, aur nginx nahi chhede.
- Match: recurring. Wahi 502, lekin is baar process dump se bhi hat chuka tha.

## 2026-12-30 — Inventory stock fix live deploy

- Date: 2026-12-30
- Area / component: live VPS deploy, Products Offline and Virtual stock
- Symptom: Stock fix local tha. Live Products par `LEHE3099` ka inventory row nahi tha. Deploy se pehle live API phir band thi, kyunki 13:24 UTC par `omsking-backend` dubara stop ho gaya tha.
- Root cause: Code commit nahi hua tha, isliye live server purana catalog pull chala raha tha. Process phir PM2 se gayab mila.
- Files changed: `ISSUE-LOG.md`
- Affected orders / SKUs / entities: live `LEHE3099` — inventory rows abhi nahi mile
- Recurrence count: 1
- Previous-fix completeness: none
- Difference from prior occurrence: N/A
- Fix applied: Commit `0726f3f` push hua. Deploy backend success. Live HEAD `0726f3f`. `omsking-backend` start karke deploy ne restart kiya. Public health 200. Live stock pull nahi chalaya, isliye Products par purana 0 abhi reh sakta hai.
- Match: deploy of the local stock fix.

## 2026-12-30 — Live Inventory par stock abhi bhi 0 dikh raha tha

- Date: 2026-12-30
- Area / component: live Inventory page, Shopify location stock, WH-001, WH-002
- Symptom: Live Inventory page par pehli rows On hand, Available, aur ATS 0 dikha rahi thin, status Not received. KPI On hand 9183 tha. Screenshot ke product Pure Modal Silk Heavy Bandhej Dupatta the.
- Root cause: Code live aa gaya tha, lekin live Mongo mein Shopify location stock nahi likha gaya. Catalog pull deploy ke baad nahi chala. Isliye `LEHE3099` aur `15723` jaise SKU ke inventory rows missing the, aur page 0 dikhata tha.
- Files changed: `ISSUE-LOG.md`
- Affected orders / SKUs / entities: live Leheriya. Check kiye `15723` WH-002 99, `LEHE3099` WH-001 1 / WH-002 0, `LEH-KDS467` WH-002 1000. Pull ke baad inventory rows 31581, On hand 9722912.
- Recurrence count: 2
- Previous-fix completeness: partial. Local stock pull aur code deploy ho gaye, lekin live stock pull nahi hua, isliye live page 0 dikhati rahi.
- Difference from prior occurrence: Pehle local Products 0-0 the. Is baar live Inventory page 0 aur Not received dikha rahi thi, kyunki live rows nahi bhare gaye.
- Flag: RECURRING
- Why previous fix failed: Deploy ne naya pull code server par rakha, lekin purane live rows ko Shopify se nahi bhara.
- Structural fix: Live par dono Shopify locations ka on-hand padhkar WH-001 aur WH-002 likha. Agla catalog pull bhi yahi karega.
- Fix applied: Live pull ne 31578 warehouse rows likhe. `15723` Shopify virtual on-hand 99 se match. `LEHE3099` Offline 1. Public health 200. Page refresh ke baad naya stock dikhega.
- Match: recurring. Wahi 0 stock, lekin is baar live data nahi bhara gaya tha.

## 2026-12-31 — Live API 502 paanchvi baar, root session se `pm2 delete omsking-backend`

- Date: 2026-12-31
- Area / component: live VPS, PM2, OMSKing API
- Symptom: Public health phir 502. `omsking-backend` PM2 list mein nahi tha. Mongo, Redis aur nginx active the.
- Root cause: 2026-12-30 14:04:30 UTC par `omsking-backend` ko haath se delete kiya gaya. Root history ke end mein teen baar `pm2 delete omsking-backend` aur `pm2 save` hai. Yeh commands 12:42–14:47 UTC ke root password session (IP 212.70.110.214) mein chale. Subah ke stops hosting web console (169.254.0.1) se hue the, jab `oarfex` chhodkar baaki apps stop kiye gaye. Koi cron ya timer process ko nahi rokta. App crash nahi hua.
- Correction: Pichhli entry mein `pm2 delete 0` ko 13:01 ka stop bataya tha. Woh command 08:40 ke stop ka tha.
- Files changed: `ISSUE-LOG.md`
- Affected orders / SKUs / entities: N/A — poori live API lagbhag 9.5 ghante band rahi
- Recurrence count: 5
- Previous-fix completeness: partial. Start ne API wapas chalu ki, lekin root access wala vyakti use phir delete karta raha.
- Difference from prior occurrence: Is baar command aur session dono confirm hue. CPU record dikhata hai ki OMSKing chalne par server CPU zyadatar 50–80% aur band hone par 1–10% rehta tha. Subah CPU steal 60% se upar tha.
- Flag: RECURRING
- Why previous fix failed: Sirf restart kiya gaya. Kis session se aur kaunsi command se process hata, yeh confirm nahi hua tha.
- Structural fix: Code ya watchdog se yeh theek nahi hoga, kyunki root access wala vyakti jaan-boojhkar delete kar raha hai. Server owner se baat karke OMSKing chalane ki anumati leni hogi ya alag VPS par shift karna hoga. Background jobs ka CPU load kam karna alag kaam hai.
- Fix applied: Sirf `omsking-backend` start kiya aur `pm2 save` kiya. Lagbhag 1 minute baad online, restarts 0, Mongo connected, public health 200.
- Match: recurring. Wahi 502, is baar manual delete confirm hua.

## 2026-12-31 — Myntra Print Label par `i.info is not a function`

- Date: 2026-12-31
- Area / component: admin Myntra Print Label, react-hot-toast, Order detail, Orders list, Shipping
- Symptom: Live order `MYN-100589052533` par Print Label dabane ke baad label nahi aaya. Screen par kai baar error dikha: `i.info is not a function`. Packet ke bina wale order par click API tak nahi pahuncha.
- Root cause: Packet na hone par Print Label `toast.info(...)` call karta hai. `react-hot-toast` mein `info` method nahi hai, sirf `toast()`, `success`, `error`, `loading` hain. Call throw karti hai, catch `err.message` toast kar deta hai, aur Myntra ready-to-dispatch start hi nahi hota. Live bundle `OrderDetailPage-BVmLNQ2o.js` mein wahi `i.info("Myntra se packet ban raha hai...")` hai. Yahi call Orders aur Shipping par bhi thi. `Toast.jsx` ka `info` helper bhi `toast.info` call karta tha.
- Files changed: `apps/admin/src/pages/admin/OrderDetailPage.jsx`, `apps/admin/src/pages/admin/OrdersPage.jsx`, `apps/admin/src/pages/admin/ShippingPage.jsx`, `apps/admin/src/components/ui/Toast.jsx`, `apps/admin/src/lib/toastApi.test.js`, `ISSUE-LOG.md`
- Affected orders / SKUs / entities: live `MYN-100589052533` (Packed, AWB blank). Local check `MYN-100555332887` aur `MYN-100587159172`, dono ke Myntra line par packet khaali. Packet pehle se ho to yeh toast call nahi chalti.
- Recurrence count: 5
- Previous-fix completeness: complete. Pichhla fix purane `label-invoice` request ko Myntra portal PDF de raha tha. Is baar request us route tak gayi hi nahi.
- Difference from prior occurrence: Pehle invoice aa rahi thi aur label `label-invoice` 400 par ruk raha tha. Is baar toast `i.info is not a function` hai, aur label click ke baad koi ship ya label request nahi gayi.
- Flag: RECURRING
- Why previous fix failed: Pichhle tests portal PDF aur Print Label ke request path ko check karte the. `toast.info` ko check nahi kiya. Jis order par packet pehle se tha, Print Label yeh call skip kar deta tha, isliye woh check pass ho sakta tha. Packet na hone par naya Print Label isi call par ruk jata hai.
- Structural fix: Packing notice ab `toast()` se aati hai, jo library deta hai. Test har admin `toast.*` call ko un methods se milata hai jo `react-hot-toast` par sach mein hain, taaki `toast.info` wapas na aa sake.
- Fix applied: Teen Print Label screens aur toast helper se `toast.info` hata diya. Local par do bina-packet Myntra orders aur Orders list par Print Label dabaya. Toast `Myntra se packet ban raha hai` aaya, `info is not a function` nahi aaya. Ship request mock par ruki, Myntra ready-to-dispatch nahi chalaya. Tests 74/74, admin build pass. Live admin deploy nahi kiya, isliye live screen par purana bundle abhi yahi error de sakta hai.
- Match: recurring. Wahi Myntra Print Label, lekin is baar wajah missing `toast.info` hai.
