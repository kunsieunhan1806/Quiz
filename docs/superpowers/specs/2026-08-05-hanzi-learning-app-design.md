# Thiết kế ứng dụng Hanzi

**Ngày:** 2026-08-05  
**Trạng thái:** Đã được người dùng duyệt trong phiên brainstorming  
**Tên sản phẩm:** Hanzi

## 1. Tóm tắt

Hanzi là ứng dụng web nhiều người dùng dành cho người Việt học tiếng Trung giản thể. Sản phẩm lấy cảm hứng từ vòng lặp học của Quizlet nhưng có cấu trúc dữ liệu và trải nghiệm chuyên biệt cho tiếng Trung: Hán tự, pinyin, nghĩa tiếng Việt, ví dụ, phát âm, luyện viết nét, đề HSK mô phỏng ngắn và ôn tập ngắt quãng.

Ứng dụng sử dụng Vue 3 cho frontend, Fastify chạy Node.js cho API, Prisma làm lớp truy cập dữ liệu và PostgreSQL làm cơ sở dữ liệu. Toàn bộ frontend, API và database chạy bằng Docker Compose.

## 2. Mục tiêu và tiêu chí thành công

### Mục tiêu

- Cho phép mỗi người dùng đăng ký, đăng nhập và quản lý các bộ từ của mình.
- Cung cấp các bộ từ HSK mẫu để có thể bắt đầu học ngay.
- Hỗ trợ bộ từ riêng tư/công khai, tìm kiếm và sao chép bộ công khai.
- Cung cấp flashcard, quiz, ôn tập ngắt quãng, luyện viết nét và đề HSK mô phỏng ngắn.
- Lưu lịch sử học và hiển thị tiến độ có ý nghĩa: thẻ đến hạn, độ chính xác, thời gian học và chuỗi ngày học.
- Khởi động toàn bộ hệ thống bằng một lệnh `docker compose up --build`.

### Tiêu chí thành công của bản đầu

- Người dùng mới có thể đăng ký, chọn bộ HSK mẫu và bắt đầu học mà không cần nhập dữ liệu trước.
- Người dùng có thể tạo bộ từ, đặt riêng tư/công khai, chỉnh sửa thẻ và sao chép bộ công khai.
- Kết quả ôn tập còn nguyên sau khi đăng xuất, đăng nhập lại hoặc khởi động lại Docker.
- Luyện viết kiểm tra được thứ tự và hướng nét cơ bản đối với chữ có dữ liệu nét.
- Đề HSK 10 hoặc 20 câu hoạt động ổn định, có giới hạn thời gian và kết quả chi tiết sau khi nộp.
- Các hành trình quan trọng vượt qua kiểm thử tự động và giao diện dùng được trên mobile lẫn desktop.

## 3. Phạm vi

### Có trong bản đầu

- Tài khoản bằng email và mật khẩu; đăng nhập, đăng xuất và làm mới phiên.
- Landing page, dashboard, hồ sơ và thống kê học tập.
- Tạo, đọc, sửa, xóa bộ từ và thẻ thuộc sở hữu của người dùng.
- Bộ từ `PRIVATE` hoặc `PUBLIC`; tìm kiếm và sao chép bộ công khai.
- Một bộ dữ liệu khởi đầu do dự án biên soạn, gồm tối thiểu 30 thẻ tiếng Trung giản thể ở mức nhập môn và được gắn nhãn `HSK 1 starter`. Bộ này không tự nhận là ngân hàng câu hỏi HSK chính thức hoặc danh sách HSK đầy đủ.
- Flashcard hai mặt, đảo chiều, phát âm `zh-CN`, pinyin, nghĩa tiếng Việt và ví dụ.
- Quiz theo bộ từ, trả kết quả ngay sau từng câu.
- Ôn tập ngắt quãng với bốn mức `Quên`, `Khó`, `Tốt`, `Dễ`.
- Luyện viết có hoạt ảnh/gợi ý nét, vùng tự viết, hoàn tác, viết lại và kiểm tra thứ tự/hướng nét cơ bản.
- Đề HSK mô phỏng ngắn gồm nghe và đọc, lựa chọn 10 hoặc 20 câu, có đồng hồ và kết quả chi tiết sau khi nộp.
- Docker Compose, migration, seed data, health check và kiểm thử tự động.

### Để sau bản đầu

- Giáo viên, lớp học, giao bài và bảng xếp hạng.
- Nhận dạng chữ viết tay tự do hoặc chấm độ đẹp của chữ.
- Đề thi đầy đủ/chính thức cho HSK 1–6, phần viết câu hoặc chứng chỉ.
- Bình luận, theo dõi người dùng và mạng xã hội nội bộ.
- Đăng nhập Google, xác minh email và quên mật khẩu tự phục vụ.
- AI tạo flashcard, nhập PDF/Word, TTS trả phí và audio thu sẵn.
- Thông báo đẩy, ứng dụng mobile native, dark mode và gói trả phí.

## 4. Kiến trúc

### Monorepo

```text
apps/
  web/       Vue 3 + Vite + TypeScript + Vue Router + Pinia
  api/       Fastify + TypeScript + Prisma
packages/
  shared/    Kiểu dữ liệu, hằng số và schema hợp đồng dùng chung
prisma/      Schema, migrations và seed
docker/      Cấu hình Nginx và hỗ trợ container
```

Monorepo sử dụng npm workspaces để không yêu cầu cài thêm package manager ngoài Node.js.

### Dịch vụ Docker Compose

- `web`: build Vue bằng multi-stage Dockerfile, phục vụ file tĩnh qua Nginx và proxy `/api` đến API.
- `api`: Fastify API, chạy migration khi triển khai theo lệnh riêng và cung cấp `/api/health`.
- `db`: PostgreSQL với named volume để dữ liệu tồn tại sau khi container được tạo lại.
- `migrate`: one-shot service chạy `prisma migrate deploy` và seed idempotent; `api` chỉ khởi động sau khi service này thành công.

Trình duyệt chỉ giao tiếp cùng origin với Nginx. API dùng Prisma để truy cập PostgreSQL. Phát âm và kiểm tra nét chạy phía trình duyệt; backend chỉ lưu kết quả học.

### Ranh giới module API

- `auth`: đăng ký, đăng nhập, refresh, đăng xuất và quản lý refresh session.
- `users`: hồ sơ và thống kê cá nhân.
- `decks`: CRUD bộ từ, quyền riêng tư, tìm kiếm và sao chép.
- `cards`: CRUD thẻ và sắp xếp thứ tự.
- `study`: quiz, lịch ôn, ghi nhận câu trả lời và dashboard.
- `writing`: nhận kết quả một phiên luyện viết và tổng hợp thống kê.
- `exams`: tạo attempt, lấy câu tiếp theo, lưu đáp án, nộp bài và xem kết quả.

Mỗi module có route, schema request/response, service và repository riêng. Logic nghiệp vụ không nằm trong Vue component hoặc route handler.

## 5. Thiết kế giao diện

Thiết kế bám theo `Hanzi App.dc.html` do người dùng cung cấp.

### Hệ thống hình ảnh

- Nền giấy kem `#f5ead8`, bề mặt `#ebddc5`, chữ `#201e1d`.
- Màu nhấn cam gốm `#c67139` và xanh ô-liu `#7a8a5e`.
- Font tiêu đề Caprasimo; font nội dung Figtree. Font được self-host trong bundle frontend và luôn có system-font fallback.
- Card bo lớn, nút pill, bóng đổ mềm và chuyển động ngắn.
- Chữ Hán phải dùng fallback font CJK dễ đọc nếu font thương hiệu không có glyph phù hợp.
- Responsive từ mobile đến desktop; mọi thao tác học chính dùng được bằng bàn phím.

### Điều hướng sau đăng nhập

- `Trang chủ`: dashboard và thẻ đến hạn.
- `Khám phá`: tìm bộ từ công khai theo từ khóa, cấp HSK và tag.
- `Bộ từ của tôi`: bộ do người dùng tạo hoặc sao chép.
- `Ôn tập`: hàng đợi thẻ đến hạn trên tất cả bộ từ.
- Avatar: hồ sơ, thống kê và đăng xuất.

### Các route frontend

- `/`: landing page.
- `/login`, `/register`: xác thực.
- `/app`: dashboard.
- `/explore`: thư viện công khai.
- `/decks`: bộ từ của tôi.
- `/decks/new`, `/decks/:id/edit`: editor bộ từ.
- `/decks/:id`: chi tiết bộ từ.
- `/study/:deckId/flashcards`: flashcard theo bộ.
- `/study/:deckId/quiz`: quiz theo bộ.
- `/review`: ôn thẻ đến hạn.
- `/write/:deckId`: luyện viết các chữ trong bộ.
- `/exams`: chọn cấp và số câu.
- `/exams/:attemptId`: làm đề.
- `/exams/:attemptId/result`: kết quả.
- `/profile`: hồ sơ và thống kê.

## 6. Luồng nghiệp vụ

### Tài khoản

1. Người dùng đăng ký bằng email, mật khẩu và tên hiển thị.
2. API băm mật khẩu, tạo tài khoản và refresh session.
3. Access token JWT ngắn hạn được trả về cho frontend và chỉ giữ trong bộ nhớ.
4. Refresh token ngẫu nhiên được lưu dưới dạng hash trong database; bản rõ chỉ đặt trong cookie `HttpOnly`, `Secure` ở production và `SameSite=Lax`.
5. Khi access token hết hạn, frontend gọi endpoint refresh cùng origin rồi thử lại request đúng một lần.

### Bộ từ

1. Chủ sở hữu tạo bộ từ và ít nhất hai thẻ trước khi xuất bản.
2. Mỗi thẻ có Hán tự, pinyin và nghĩa tiếng Việt bắt buộc; các trường ví dụ là tùy chọn.
3. Bộ `PRIVATE` chỉ chủ sở hữu được đọc. Bộ `PUBLIC` cho phép cả khách chưa đăng nhập đọc trang chi tiết và nội dung thẻ; mọi thao tác thay đổi hoặc sao chép vẫn bắt buộc đăng nhập, và chỉ chủ sở hữu được thay đổi bộ gốc.
4. Sao chép tạo `Deck` và `Card` mới thuộc người sao chép, lưu `sourceDeckId` để truy nguồn nhưng không đồng bộ thay đổi về sau.
5. Xóa bộ từ dùng transaction để xóa thẻ và trạng thái liên quan theo quy tắc cascade đã định nghĩa.

### Flashcard và quiz

- Flashcard hiển thị Hán tự/pinyin ở mặt trước và nghĩa/ví dụ ở mặt sau; người dùng có thể đảo chiều.
- Nút loa dùng Web Speech API với locale `zh-CN`. Nếu không có voice phù hợp, giao diện thông báo ngắn và tiếp tục hoạt động bằng văn bản.
- Quiz theo bộ sinh câu hỏi từ dữ liệu thẻ và các đáp án nhiễu trong cùng bộ. Quiz cho phản hồi ngay và lưu `StudyAttempt`.

### Ôn tập ngắt quãng

Mỗi cặp `User`–`Card` có một `ReviewState`. Hệ thống sử dụng biến thể SM-2 đơn giản:

- `Quên`: đặt repetitions về 0, giảm ease 0,20 và hẹn lại sau 10 phút.
- `Khó`: interval mới bằng tối đa 1 ngày hoặc interval hiện tại nhân 1,2; giảm ease 0,15.
- `Tốt`: lần đầu 1 ngày, lần hai 3 ngày, các lần sau bằng interval nhân ease.
- `Dễ`: lần đầu 3 ngày, lần hai 7 ngày, các lần sau bằng interval nhân ease nhân 1,3; tăng ease 0,15.
- Ease luôn nằm trong khoảng 1,30–2,80. Interval ngày được làm tròn lên và `dueAt` lưu bằng UTC.

Mỗi lần đánh giá ghi một `StudyAttempt`. API là nguồn sự thật duy nhất cho lịch mới; frontend không tự tính lịch.

### Luyện viết

- Frontend dùng Hanzi Writer và dữ liệu nét tương ứng để hiển thị hoạt ảnh và chế độ quiz nét.
- Chuỗi có nhiều Hán tự được tách thành từng ký tự CJK; dấu câu và ký tự không có dữ liệu nét được bỏ qua có thông báo.
- Người dùng có thể bật gợi ý, hoàn tác hoặc viết lại.
- Việc kiểm tra giới hạn ở thứ tự và hướng nét mà thư viện hỗ trợ; không đưa ra điểm đẹp/xấu.
- Kết thúc mỗi chữ, frontend gửi một `StudyAttempt` có mode `WRITING` và metadata gồm ký tự, số nét, số lỗi và số lần dùng gợi ý.
- Nếu dữ liệu nét không tải được, giao diện cho phép thử lại hoặc bỏ qua chữ đó mà không làm mất tiến độ phiên.

### Đề HSK mô phỏng ngắn

- Người dùng chọn nhãn cấp HSK có dữ liệu và độ dài 10 hoặc 20 câu.
- Bản đầu sinh câu từ các thẻ HSK mẫu: nghe nhận diện từ/câu ngắn và đọc chọn Hán tự, pinyin hoặc nghĩa đúng.
- Câu hỏi và đáp án nhiễu được snapshot vào `ExamAttempt` khi bắt đầu để đề không đổi giữa phiên.
- Phần nghe dùng Web Speech API `zh-CN` và giới hạn hai lượt phát mỗi câu. Nếu trình duyệt không hỗ trợ TTS, người dùng không thể bắt đầu phần nghe và được hướng dẫn dùng trình duyệt phù hợp; đề không âm thầm chuyển thành câu đọc.
- Thời gian mặc định là 10 phút cho 10 câu và 20 phút cho 20 câu. `startedAt` và `expiresAt` do server cấp.
- Mỗi đáp án được lưu ngay. Frontend giữ một hàng đợi cục bộ khi mất mạng và đồng bộ lại khi kết nối phục hồi.
- Không hiển thị đúng/sai trước khi nộp. Hết giờ sẽ tự nộp.
- Endpoint nộp bài idempotent: các lần gọi sau trả cùng kết quả đã chốt.
- Kết quả gồm tổng điểm, điểm nghe, điểm đọc, thời gian và giải thích từng câu.
- Nội dung chỉ là bài luyện do ứng dụng sinh, không được gắn nhãn là đề HSK chính thức.

## 7. Mô hình dữ liệu

Tất cả bảng dùng UUID, `createdAt` và `updatedAt` khi phù hợp.

### `User`

- `email` unique, chuẩn hóa lowercase.
- `passwordHash`.
- `displayName`.
- `timezone`: IANA timezone, mặc định `Asia/Bangkok` và được cập nhật từ trình duyệt sau khi đăng nhập.
- `currentStreak`, `lastStudyDate`.

### `RefreshSession`

- `userId`, `tokenHash`, `expiresAt`, `revokedAt`.
- Một lần refresh sẽ rotate token và revoke token cũ.

### `Deck`

- `ownerId`, `title`, `description`.
- `visibility`: `PRIVATE` hoặc `PUBLIC`.
- `hskLevel`: nullable enum `HSK1`–`HSK6`.
- `tags`: mảng chuỗi chuẩn hóa.
- `sourceDeckId`: nullable self-reference.
- `isOfficialSeed`: boolean để nhận diện dữ liệu mẫu của ứng dụng.
- `version`: số nguyên tăng sau mỗi lần ghi, dùng để từ chối bản lưu tổng hợp dựa trên dữ liệu cũ.

### `Card`

- `id` là UUID ổn định; editor giữ nguyên ID của thẻ đã lưu và cấp UUID mới cho thẻ mới.
- `deckId`, `hanzi`, `pinyin`, `meaningVi`.
- `exampleZh`, `examplePinyin`, `exampleVi`: nullable.
- `position` để giữ thứ tự ổn định.

### `ReviewState`

- Unique `(userId, cardId)`.
- `dueAt`, `intervalDays`, `easeFactor`, `repetitions`, `lapses`.

### `StudyAttempt`

- `userId`, `deckId`, `cardId` nullable khi attempt không gắn một thẻ duy nhất.
- `mode`: `FLASHCARD`, `QUIZ`, `REVIEW`, `WRITING`.
- `rating` nullable, `isCorrect` nullable, `answeredAt`.
- `metadata` JSONB cho dữ liệu phụ có schema theo mode.

### `StudySession`

- `userId`, `deckId` nullable và `mode`: `FLASHCARD`, `QUIZ`, `REVIEW`, `WRITING`.
- `startedAt`, `endedAt` nullable, `durationSeconds` và `completedItems`.
- API mở session khi bắt đầu và chốt session khi kết thúc; session bỏ dở không được cộng vào thời gian học.
- Dashboard cộng thời lượng của các session đã chốt và thời lượng của exam đã nộp. Mỗi session được giới hạn tối đa hai giờ để dữ liệu treo không làm sai thống kê.

### `ExamAttempt`

- `userId`, `hskLevel`, `questionCount`.
- `status`: `IN_PROGRESS`, `SUBMITTED`, `EXPIRED`.
- `startedAt`, `expiresAt`, `submittedAt` nullable.
- `questionSnapshot` JSONB chứa stem, options, đáp án đúng, giải thích, loại câu và card nguồn.
- `score`, `listeningScore`, `readingScore` nullable trước khi nộp.

### `ExamAnswer`

- Unique `(attemptId, questionIndex)`.
- `selectedOption`, `isCorrect` nullable trước khi chấm, `answeredAt`.
- `playCount` cho câu nghe.

## 8. API và hợp đồng lỗi

API đặt dưới `/api/v1`. Các nhóm endpoint:

- `/auth/register`, `/auth/login`, `/auth/refresh`, `/auth/logout`.
- `/users/me`, `/users/me/stats`.
- `/decks`, `/decks/:id`, `/decks/:id/copy`, `/decks/:id/cards`.
- `/explore/decks`.
- `/study/quiz`, `/study/attempts`, `/review/due`, `/review/:cardId/rate`.
- `/study/sessions`, `/study/sessions/:id/complete`.
- `/writing/attempts`.
- `/exams`, `/exams/:id`, `/exams/:id/answers`, `/exams/:id/submit`, `/exams/:id/result`.

Lỗi có dạng:

```json
{
  "error": {
    "code": "DECK_FORBIDDEN",
    "message": "Bạn không có quyền truy cập bộ từ này.",
    "details": null,
    "requestId": "uuid"
  }
}
```

Các status chính: 400 validation, 401 chưa xác thực, 403 không đủ quyền, 404 không tồn tại, 409 xung đột, 429 giới hạn tần suất và 500 lỗi ngoài dự kiến. Lỗi 500 không trả stack trace hoặc chi tiết database.

## 9. Bảo mật và độ tin cậy

- Mật khẩu băm bằng Argon2id.
- Rate limit cho đăng ký, đăng nhập và refresh.
- Validation runtime cho mọi body, params và query; giới hạn độ dài chuỗi và số thẻ trong một request.
- Kiểm tra quyền ở service trước mọi thao tác đọc/ghi dữ liệu riêng tư.
- Nginx và Fastify thiết lập security headers; CORS chỉ cho origin cấu hình nếu dev server chạy tách origin.
- Prisma parameter hóa truy vấn; không xây SQL từ dữ liệu người dùng.
- Secrets chỉ đọc từ biến môi trường và không ghi log token/mật khẩu.
- Request có `requestId`; log dạng cấu trúc và che dữ liệu nhạy cảm.
- Editor lưu draft vào localStorage theo user/deck và xóa draft sau khi lưu thành công.
- Clone deck, submit exam và các cập nhật nhiều bảng dùng transaction.
- API submit và save-answer của exam chịu được retry mà không nhân đôi dữ liệu.
- API không gửi đáp án đúng hoặc giải thích trong payload đề trước khi attempt được nộp.
- Chuỗi ngày học được cập nhật theo `User.timezone` khi có StudyAttempt hợp lệ hoặc ExamAttempt được nộp.
- `/api/health` kiểm tra API và kết nối database; Nginx có `/healthz`; PostgreSQL dùng `pg_isready`; Docker health checks điều phối thứ tự khởi động.

## 10. Kiểm thử

### Unit

- Auth token rotation, kiểm tra quyền và chuẩn hóa email.
- Thuật toán ôn tập cho cả bốn rating và các giới hạn ease/interval.
- Sinh câu hỏi, đáp án nhiễu, chia phần nghe/đọc, chấm điểm và hết giờ.
- Tách chuỗi Hán tự cho luyện viết và schema metadata theo mode.
- Chốt StudySession, giới hạn thời lượng và tính chuỗi ngày theo timezone.

### Component

- Form bộ từ/thẻ, validation và draft.
- Flashcard, rating controls và bàn phím.
- Canvas luyện viết, hint/reset/error fallback.
- Exam timer, audio play limit, autosave và kết quả.

### Integration

- Fastify API chạy với PostgreSQL test thực.
- Transaction clone/xóa deck, quyền bộ riêng, refresh rotation, review scheduling và exam submit idempotency.
- Migration từ database rỗng và seed chạy lặp lại an toàn.

### End-to-end

- Đăng ký → mở bộ HSK mẫu → học → đánh giá → dashboard cập nhật.
- Tạo bộ riêng → thêm thẻ → xuất bản → tài khoản khác tìm và sao chép.
- Hoàn thành một phiên luyện viết và xem thống kê.
- Làm đề 10 câu, lưu lại sau gián đoạn mạng giả lập, nộp và xem kết quả.
- Tự nộp khi hết giờ và retry submit không đổi điểm.

### Chất lượng giao diện

- Responsive ở mobile, tablet và desktop.
- Điều hướng bàn phím, focus rõ, nhãn cho nút icon và độ tương phản phù hợp.
- Kiểm tra Chrome/Edge; TTS là progressive enhancement cho flashcard nhưng là điều kiện bắt đầu phần nghe của exam.

Pipeline bắt buộc chạy lint, TypeScript check, unit/component/integration test và build. End-to-end chạy trong Docker Compose test trước khi phát hành.

## 11. Vận hành và cấu hình

- Cung cấp `.env.example`; không commit `.env` thật.
- PostgreSQL dùng named volume và charset UTF-8.
- Seed có thể chạy nhiều lần mà không nhân bản deck mẫu. Toàn bộ 30 thẻ mẫu có ví dụ tiếng Trung, pinyin và nghĩa tiếng Việt để đủ dữ liệu sinh câu nghe/đọc.
- Dữ liệu nét cho chữ mẫu được đóng gói trong frontend image; chữ do người dùng nhập nhưng chưa có dữ liệu sẽ dùng trạng thái fallback, không phụ thuộc CDN ở runtime.
- Các container chạy non-root khi image hỗ trợ.
- `docker compose up --build` chạy one-shot service `migrate`, sau đó khởi động API và web. `prisma migrate deploy` cùng seed idempotent an toàn khi được gọi lại và không tạo dữ liệu mẫu trùng lặp.

## 12. Quyết định đã chốt

- Nhiều người dùng, email/mật khẩu và JWT.
- Tiếng Trung giản thể; nội dung/giải thích bằng tiếng Việt.
- Vue 3 SPA + Fastify + Prisma + PostgreSQL.
- Toàn bộ hệ thống chạy bằng Docker Compose.
- Thiết kế lấy `Hanzi App.dc.html` làm nguồn hình ảnh chính.
- Web Speech API cho phát âm.
- Ôn tập ngắt quãng bốn mức.
- Luyện viết có kiểm tra nét cơ bản, không nhận dạng chữ tự do.
- Đề HSK ngắn 10/20 câu, không phải đề chính thức đầy đủ.

Mọi mở rộng ngoài danh sách bản đầu phải đi qua một thiết kế và kế hoạch riêng.
