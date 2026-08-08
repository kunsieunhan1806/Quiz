# Thiết kế khóa học tương tác HSK 1

**Ngày:** 2026-08-08

**Trạng thái:** Các phần thiết kế đã được người dùng duyệt; chờ người dùng rà soát đặc tả chính thức

**Sản phẩm:** Hanzi

**Phạm vi:** Khóa học HSK 1 từ bộ tài liệu cục bộ do người dùng cung cấp

## 1. Tóm tắt quyết định

Hanzi sẽ bổ sung một khóa học HSK 1 có hướng dẫn, dùng nội dung đã được chuẩn hóa từ bộ giáo trình, sách bài tập, đáp án, tập viết và audio cục bộ. Khóa học không chỉ hiển thị PDF mà biến tài liệu thành 15 bài học tương tác, ba checkpoint và một đề HSK 1 mô phỏng.

Nhịp học mặc định là 25–35 phút mỗi ngày. Mỗi bài đưa người học qua mục tiêu, từ vựng, hội thoại–nghe, ngữ pháp, phát âm–luyện viết và bài kiểm tra cuối bài. Khóa học dùng lại flashcard, quiz, ôn tập ngắt quãng, luyện viết và đề mô phỏng hiện có thay vì tạo các vòng lặp học trùng lặp.

Nội dung khóa học được quản lý như dữ liệu phiên bản hóa trong repository. PostgreSQL chỉ lưu trạng thái và kết quả riêng của từng người dùng. Cấu trúc này cho phép bổ sung HSK 2 trở lên sau này mà không phải thay đổi nền tảng tiến độ.

## 2. Nguồn đầu vào đã khảo sát

Thư mục nguồn là `E:\STUDY IN HOME\Quiz\Quiz\HSK1`. Thư mục này là nguồn chỉ đọc và không được mã triển khai thay đổi.

Đã đọc và lập chỉ mục:

- 5 tệp PDF, tổng cộng 354 trang;
- 123 tệp MP3, tổng thời lượng khoảng 4 giờ 20 phút;
- 86 track giáo trình, gồm phần mở đầu và bài 1–15;
- 37 track sách bài tập, gồm bài 1–15 và bài 16 là đề mô phỏng;
- không có tệp PDF hoặc MP3 lỗi khi đọc;
- checksum tổng hợp của 129 tệp nguồn: `e3c3e315cd688defe71c5f62a43cdd462fb92e3a79a6d97468875db5592a47ca`.

Các nguồn gồm:

- `HSK1 Sách giáo khoa.pdf` — 143 trang;
- `HSK1 Sách bài tập.pdf` — 137 trang;
- `HSK-1-BH.pdf` — 6 trang đáp án bài học;
- `HSK-1-BT.pdf` — 34 trang đáp án bài tập;
- `Hsk 1 tập viết bản.pdf` — 34 trang luyện viết;
- `MP3 giáo trình HSK 1` — audio cho giáo trình;
- `MP3 bài tập HSK 1` — audio cho bài tập và đề mô phỏng.

OCR và nhận dạng lời nói chỉ là công cụ nhập và đối chiếu. Trang sách và audio gốc là nguồn chuẩn. Không đưa văn bản OCR hoặc transcript chưa được kiểm tra vào nội dung phát hành.

## 3. Mục tiêu

### 3.1. Mục tiêu người học

- Có một lộ trình rõ ràng thay vì phải tự dò nhiều PDF và thư mục audio.
- Học từng bài trong 25–35 phút và tiếp tục đúng vị trí ở lần mở sau.
- Luyện đủ từ vựng, nghe, nói, đọc, phát âm, ngữ pháp và viết chữ Hán.
- Biết phần nào chưa vững và nhận được hàng đợi ôn tập phù hợp.
- Làm checkpoint sau mỗi năm bài và đề HSK 1 mô phỏng cuối khóa.

### 3.2. Mục tiêu sản phẩm

- Tái sử dụng các module Deck/Card, Study, Review, Writing và Exam hiện có.
- Giữ nội dung khóa học độc lập với dữ liệu tiến độ người dùng.
- Nhập nội dung có kiểm chứng và phát hiện file media thiếu trước khi build.
- Giữ nguyên trải nghiệm Docker một lệnh và dữ liệu PostgreSQL bền vững.
- Chuẩn bị cấu trúc có thể mở rộng cho HSK 2–6.

### 3.3. Ngoài phạm vi

- Tự động xuất bản trực tiếp kết quả OCR hoặc transcript.
- Hiển thị toàn bộ trang PDF như trình đọc sách chính.
- Tự động tạo bài bằng AI khi ứng dụng đang chạy.
- Chấm độ đẹp của chữ viết tay.
- Đăng hoặc phân phối bộ tài liệu nguồn lên một dịch vụ công cộng.
- Cơ chế học thích ứng đầy đủ; bản đầu chỉ đề xuất ôn theo lỗi và kết quả.

## 4. Bản đồ khóa học

### 4.1. Ba chặng

1. **Nền tảng — bài 1–5:** phát âm, chào hỏi, giới thiệu bản thân và gia đình.
2. **Giao tiếp hằng ngày — bài 6–10:** năng lực, ngày tháng, ăn uống, mua sắm và địa điểm.
3. **Vận dụng — bài 11–15:** thời gian, thời tiết, hoạt động, trải nghiệm và phương tiện.

Sau bài 5, 10 và 15 có một checkpoint. Bài 16 là đề HSK 1 mô phỏng. Các bài luôn có thể mở; checkpoint và đề thi được khuyến nghị theo lộ trình nhưng không khóa cứng.

### 4.2. Danh mục 15 bài

| Bài | Tiêu đề | Trọng tâm chính |
|---:|---|---|
| 1 | 你好 | Chào hỏi; hệ thống thanh mẫu, vận mẫu và bốn thanh; nét cơ bản đầu tiên |
| 2 | 谢谢你 | Cảm ơn, xin lỗi, tạm biệt; phát âm và thanh nhẹ; nhóm nét tiếp theo |
| 3 | 你叫什么名字 | Tên và giới thiệu; `什么`, câu chữ `是`, câu hỏi `吗` |
| 4 | 她是我的汉语老师 | Người, nghề nghiệp và quốc tịch; `谁`, `哪`, `的`, `呢` |
| 5 | 她女儿今年二十岁 | Gia đình, tuổi và số dưới 100; `几`, `了`, `多大`; văn hóa hỏi tuổi |
| 6 | 我会说汉语 | Khả năng và ngôn ngữ; `会`, câu vị ngữ tính từ, `怎么` |
| 7 | 今天几号 | Ngày tháng và thứ; câu vị ngữ danh từ; liên động đi đâu làm gì |
| 8 | 我想喝茶 | Ăn uống và mua sắm; `想`, `多少`, lượng từ và cách nói giá tiền |
| 9 | 你儿子在哪儿工作 | Vị trí và nơi làm việc; động từ/giới từ `在`, `哪儿`, `呢` |
| 10 | 我能坐这儿吗 | Vị trí, tồn tại và xin phép; `有`, `和`, `能`, câu cầu khiến `请`; văn hóa họ tên |
| 11 | 现在几点 | Thời gian và sinh hoạt; cách nói giờ, từ thời gian làm trạng ngữ, `前` |
| 12 | 明天天气怎么样 | Thời tiết; `怎么样`, câu chủ–vị làm vị ngữ, `太`, `会` chỉ khả năng xảy ra |
| 13 | 他在学做中国菜呢 | Hành động đang diễn ra và điện thoại; `在……呢`, số điện thoại, `吧` |
| 14 | 她买了不少衣服 | Mua sắm và hành động đã hoàn thành; `了`, `后`, `啊`, `都` |
| 15 | 我是坐飞机来的 | Trải nghiệm và phương tiện; câu `是……的`, ngày tháng; văn hóa phương tiện liên lạc |

### 4.3. Đặc điểm nội dung gốc cần bảo toàn

- Bài 1–2 ưu tiên bắt chước và phân biệt phát âm, không ép vào mẫu ngữ pháp của các bài sau.
- Bài 3–15 trong sách bài tập đều có nghe, đọc, ngữ âm và chữ Hán.
- Bài 3–15 thường có ba tình huống, 10–15 từ và 3–4 điểm ngôn ngữ.
- Giáo trình bao phủ 150 từ HSK 1 và đánh dấu riêng từ ngoài cấp độ.
- Chương trình viết gồm 17 nét, 6 quy tắc thứ tự nét, 7 kiểu kết cấu, 52 chữ đơn và 18 bộ thủ/thành phần.
- Nội dung văn hóa xuất hiện sau bài 5, 10 và 15.

## 5. Cấu trúc một bài học

Mỗi bài có sáu bước ổn định. Bài 1–2 dùng biến thể ưu tiên phát âm nhưng vẫn giữ cùng khung điều hướng.

### 5.1. Mục tiêu và khởi động

- Hiển thị 2–4 kết quả đầu ra cụ thể.
- Cho biết thời lượng dự kiến và các bước của bài.
- Có một câu hỏi hoặc tình huống ngắn kích hoạt kiến thức cũ.

### 5.2. Từ vựng

- Hán tự, pinyin có dấu, nghĩa tiếng Việt và từ loại nếu có.
- Câu ví dụ gồm tiếng Trung, pinyin và bản dịch đã kiểm tra.
- Audio gốc theo từ hoặc theo track phù hợp.
- Nút đưa trực tiếp vào flashcard/quiz của bộ từ chính thức tương ứng.
- Từ ngoài cấp độ được gắn nhãn rõ, không tính vào độ phủ 150 từ HSK 1.

### 5.3. Hội thoại và nghe

- Có chế độ nghe toàn đoạn và từng câu/đoạn nhỏ.
- Cho phép ẩn hoặc hiện Hán tự, pinyin và bản dịch độc lập.
- Điều khiển tốc độ `0.75×` và `1×`, phát lại, tua và transcript dễ truy cập.
- Bài nghe nhỏ cho phản hồi ngay sau từng câu.

Nếu track gốc không tách đúng từng câu, manifest lưu mốc thời gian bắt đầu/kết thúc hoặc dùng track cấp đoạn. Không cắt lại tệp nguồn một cách mất mát.

### 5.4. Ngữ pháp

- Mỗi điểm gồm giải thích ngắn bằng tiếng Việt, cấu trúc, ví dụ đúng theo cấp độ và lỗi thường gặp.
- Bài tập nhỏ có phản hồi ngay và lời giải sau khi trả lời.
- Nội dung bài 1–2 có thể thay phần ngữ pháp bằng luyện thanh mẫu, vận mẫu, thanh điệu và quy tắc pinyin.

### 5.5. Phát âm và luyện viết

- Phát âm bám đúng tiến trình của từng bài: phân biệt âm ở bài đầu, tổ hợp thanh hai âm tiết ở bài 6–10, tổ hợp ba âm tiết ở bài 11–15.
- Chữ viết lấy từ phần chữ Hán và tập viết của đúng bài.
- Dùng module Hanzi Writer hiện có để hoạt ảnh và kiểm tra thứ tự/hướng nét.
- Dữ liệu viết được liên kết theo ký tự, không nhúng ảnh trang tập viết vào luồng chính.

### 5.6. Kiểm tra cuối bài

- Kết hợp nghe, đọc, từ vựng và ngữ pháp.
- Không gửi đáp án đúng trong payload trước khi nộp bài.
- Chỉ hiển thị kết quả sau khi nộp, kèm giải thích và liên kết quay lại phần yếu.
- Nộp bài đánh dấu bài đã học.
- Điểm dưới 70% gắn trạng thái `Cần ôn`; từ 80% trở lên gắn `Nắm vững`; khoảng 70–79% là `Đã học`.
- Người dùng có thể học tiếp ở mọi mức điểm và làm lại không giới hạn.

## 6. Checkpoint và đề mô phỏng

### 6.1. Checkpoint

- Checkpoint 1 bao phủ bài 1–5.
- Checkpoint 2 bao phủ bài 6–10 và có thể ôn lũy tích nội dung thiết yếu trước đó.
- Checkpoint 3 bao phủ bài 11–15 và có thể ôn lũy tích toàn khóa.
- Kết quả checkpoint cập nhật danh sách bài/từ cần ôn nhưng không ghi đè điểm bài học.

### 6.2. Bài 16

- Bài 16 dùng hệ thống Exam hiện có và bổ sung một biến thể đề HSK 1 mô phỏng dựa trên nguồn đã cung cấp.
- Audio `16 HSK（一级）模拟试卷.mp3` được gắn với câu nghe bằng manifest thời gian hoặc các segment được xác minh.
- Đề vẫn được ghi nhãn là bài luyện mô phỏng, không nhận là đề thi chính thức.
- Câu hỏi, lựa chọn và đáp án được snapshot khi bắt đầu; phát audio, lưu đáp án, hết giờ và nộp bài tiếp tục dùng cơ chế an toàn hiện có.

## 7. Kiến trúc nội dung

### 7.1. Nguồn sự thật

Nội dung khóa học là dữ liệu phiên bản hóa, dự kiến đặt dưới một thư mục như:

```text
content/
  courses/
    hsk1/
      course.json
      lessons/
        01-ni-hao.json
        ...
        15-wo-shi-zuo-feiji-lai-de.json
      checkpoints/
      exam/
      media-manifest.json
      source-manifest.json
```

Tên chính xác được chốt trong kế hoạch triển khai, nhưng ranh giới phải giữ nguyên: nội dung bất biến nằm trong repository; tiến độ riêng nằm trong PostgreSQL.

### 7.2. Schema nội dung

`course.json` chứa:

- ID và phiên bản khóa học;
- tiêu đề, mô tả và cấp HSK;
- ba chặng, thứ tự bài và checkpoint;
- thời lượng ước tính và điều kiện khuyến nghị.

Mỗi lesson chứa tối thiểu:

- `id`, `order`, `titleZh`, `titleVi`, `estimatedMinutes`;
- mục tiêu;
- các bước có ID ổn định;
- từ vựng tham chiếu Card ID ổn định;
- hội thoại, câu thoại và asset ID;
- điểm ngữ pháp và bài tập nhỏ;
- trọng tâm phát âm;
- danh sách ký tự luyện viết;
- cấu hình bài kiểm tra cuối bài;
- tham chiếu nguồn nội bộ phục vụ kiểm chứng, không hiển thị như nội dung học.

`media-manifest.json` chứa asset ID, tên tệp chuẩn hóa ASCII, loại media, bài, mục đích, checksum, thời lượng và nguồn gốc tương đối. Không lưu đường dẫn tuyệt đối của máy người dùng trong dữ liệu runtime.

### 7.3. Quy trình nhập

1. Đọc manifest nguồn và xác minh checksum.
2. Dùng OCR/transcript để hỗ trợ tạo bản nháp.
3. Đối chiếu thủ công hoặc có kiểm soát với trang và audio gốc.
4. Chuẩn hóa pinyin, dấu tiếng Việt, chữ Hán và tên riêng.
5. Sao chép media cần thiết sang khu vực asset riêng với tên ASCII; không sửa file gốc.
6. Chạy validator nội dung và media.
7. Chỉ dữ liệu đã xác minh mới được commit.

Các bản render/OCR/transcript tạm thời không phải là tài sản runtime và không được coi là nguồn chuẩn.

### 7.4. Phân phối media

Trong phạm vi hiện tại, audio được đóng gói trong ứng dụng Docker cục bộ và phục vụ cùng origin. Không có bước tải lên bên thứ ba. Nếu sau này triển khai công khai, phải có một quyết định riêng về quyền phân phối và cơ chế URL media có kiểm soát trước khi phát hành.

## 8. Mô hình dữ liệu tiến độ

Không tạo bảng `Course` hoặc `Lesson` chỉ để sao chép dữ liệu tĩnh. Database lưu ID và phiên bản khóa học để liên kết với catalog phiên bản hóa.

### 8.1. `CourseEnrollment`

- `id`, `userId`, `courseId`, `courseVersion`;
- `status`: `NOT_STARTED`, `IN_PROGRESS`, `COMPLETED`;
- `currentLessonId`, `currentStepId` nullable;
- `startedAt`, `completedAt`, `createdAt`, `updatedAt`;
- unique `(userId, courseId)`.

### 8.2. `LessonProgress`

- `id`, `userId`, `courseId`, `courseVersion`, `lessonId`;
- `status`: `NOT_STARTED`, `IN_PROGRESS`, `NEEDS_REVIEW`, `COMPLETED`, `MASTERED`;
- `currentStepId`;
- `latestScore`, `bestScore`, `attemptCount`;
- `studySeconds`, `startedAt`, `completedAt`;
- `revision` để chống ghi đè từ nhiều request/tab;
- unique `(userId, courseId, lessonId)`.

### 8.3. `LessonStepProgress`

- `lessonProgressId`, `stepId`;
- trạng thái bắt đầu/hoàn thành;
- `score` nullable và `state` JSON có schema theo loại bước;
- `startedAt`, `completedAt`, `updatedAt`;
- unique `(lessonProgressId, stepId)`.

### 8.4. `CourseAssessmentAttempt`

- `id`, `userId`, `courseId`, `courseVersion`;
- `lessonId` hoặc `checkpointId`;
- loại `LESSON` hoặc `CHECKPOINT`;
- trạng thái `IN_PROGRESS` hoặc `SUBMITTED`;
- snapshot câu hỏi, đáp án đang lưu và result snapshot;
- `score`, `startedAt`, `submittedAt`;
- idempotency và revision tương tự Exam để retry không nhân đôi.

### 8.5. Tích hợp mô hình hiện có

- Mỗi bài có một Deck chính thức với các Card ID ổn định.
- ReviewState tiếp tục liên kết User–Card và không bị sao chép vào bảng khóa học.
- Thêm mode khóa học phù hợp cho StudySession để thời gian học được tính vào dashboard.
- Các bài tập nhỏ có thể ghi StudyAttempt với metadata đã được validate.
- Luyện viết và đề mô phỏng dùng các bảng/module hiện có.

## 9. API

Các endpoint dự kiến dưới `/api/v1`:

- `GET /courses` — catalog khóa học khả dụng;
- `GET /courses/:courseId` — tổng quan và cấu trúc đã lọc an toàn;
- `GET /courses/:courseId/progress` — tiến độ của người dùng hiện tại;
- `POST /courses/:courseId/enrollment` — bắt đầu hoặc trả enrollment hiện có;
- `GET /courses/:courseId/lessons/:lessonId` — nội dung bài học, không gồm đáp án cuối bài;
- `PUT /courses/:courseId/lessons/:lessonId/steps/:stepId/progress` — lưu bước, idempotent và kiểm revision;
- `POST /courses/:courseId/lessons/:lessonId/assessments` — bắt đầu/lấy lại attempt;
- `PUT /course-assessments/:attemptId/answers/:questionIndex` — lưu đáp án;
- `POST /course-assessments/:attemptId/submit` — nộp và chốt kết quả idempotent;
- `GET /course-assessments/:attemptId/result` — kết quả sau nộp;
- endpoint tương đương cho checkpoint nếu không dùng cùng route lesson.

Mọi endpoint tiến độ yêu cầu đăng nhập. API lấy `userId` từ session, không nhận `userId` tùy ý từ body. Nội dung đáp án cuối bài không được gửi trước khi attempt được chốt.

## 10. Luồng dữ liệu và đồng bộ

1. Người dùng mở HSK 1; frontend lấy catalog và progress song song.
2. Nếu chưa có enrollment, nút bắt đầu tạo enrollment idempotent.
3. Khi mở bài, API trả nội dung đã validate và tiến độ bước hiện tại.
4. Frontend mở một StudySession mode khóa học.
5. Sau mỗi bước, client lưu progress với revision hiện tại.
6. Nếu mất mạng, bản cập nhật được giữ trong hàng đợi localStorage có namespace theo user/course và hiển thị `Đang chờ đồng bộ`.
7. Khi kết nối lại, client gửi lại theo thứ tự với idempotency key. Xung đột revision được tải lại và hợp nhất theo quy tắc server, không âm thầm ghi đè.
8. `Lưu và nghỉ` chốt session hiện tại và giữ con trỏ bước.
9. Nộp bài cuối cập nhật điểm và trạng thái trong một transaction.
10. Các Card trả lời sai được đưa vào hàng đợi ôn bằng ReviewState/StudyAttempt hiện có.

Hàng đợi cục bộ phải bị xóa hoặc chuyển namespace khi đăng xuất để không gửi tiến độ của người trước vào tài khoản người sau.

## 11. Giao diện

### 11.1. Điều hướng và route

Thanh điều hướng sau đăng nhập thêm mục `Khóa HSK`.

Các route:

- `/courses` — danh sách khóa;
- `/courses/hsk1` — tổng quan HSK 1;
- `/courses/hsk1/lessons/:lessonId` — bài học;
- `/courses/hsk1/checkpoints/:checkpointId` — checkpoint.

Dashboard thêm thẻ `Tiếp tục học` với tên bài, bước, phần trăm và thời gian ước tính còn lại.

### 11.2. Tổng quan HSK 1

- Hiển thị ba chặng thành lộ trình dọc.
- Mỗi bài có số thứ tự, tên Trung–Việt, thời lượng và trạng thái.
- Trạng thái: chưa học, đang học, cần ôn, đã học và nắm vững.
- Checkpoint và đề mô phỏng được làm nổi bật nhưng không khóa cứng.
- Mobile dùng danh sách thẻ một cột.

### 11.3. Không gian bài học

- Desktop: thanh bước ở trái, nội dung chính ở giữa.
- Mobile: thanh tiến độ bước gọn ở đầu.
- Chỉ tập trung vào một nhiệm vụ chính tại một thời điểm.
- Footer hành động có `Quay lại`, `Lưu và nghỉ`, `Tiếp tục`.
- Tất cả thao tác quan trọng có trạng thái lưu rõ ràng.
- Mini-practice phản hồi ngay; final assessment chỉ hiện kết quả sau nộp.

### 11.4. Hình ảnh và khả năng truy cập

- Giữ hệ thống thiết kế Hanzi: giấy kem, cam gốm, xanh ô-liu, thẻ bo lớn và chuyển động nhẹ.
- Font được self-host; không gọi Google Fonts hoặc nguồn ngoài vi phạm CSP.
- Có focus rõ, điều khiển bàn phím, reduced motion, transcript audio và nhãn cho nút icon.
- Nội dung pinyin không chỉ biểu thị bằng màu.
- Nút phát audio cho biết đang phát, lỗi, và số lần thử lại.

## 12. Xử lý lỗi

- **Nội dung sai schema:** build/seed thất bại với đường dẫn lesson/field cụ thể.
- **Media thiếu hoặc sai checksum:** validator thất bại trước build Docker phát hành.
- **Audio lỗi lúc chạy:** cho thử lại, đọc transcript hoặc tiếp tục; không mất bước đã hoàn thành.
- **Dữ liệu nét thiếu:** chỉ bỏ qua ký tự bị ảnh hưởng và ghi nhận lý do.
- **Lưu tiến độ lỗi:** giữ cập nhật trong hàng đợi, hiển thị trạng thái, retry có giới hạn rồi chờ kết nối.
- **Xung đột nhiều tab:** server trả conflict cùng revision mới; client tải lại trước khi thử hợp nhất.
- **Course version thay đổi:** giữ khả năng đọc progress cũ và có migration/map ID; không tự gắn hoàn thành dựa trên ID không còn tồn tại.
- **Assessment hết hạn hoặc đã nộp:** trả result đã chốt, không tạo điểm mới.
- **Docker/API tạm dừng:** sau khởi động lại, progress server và hàng đợi local tiếp tục đồng bộ an toàn.

## 13. Validation nội dung

Validator phải kiểm tra tối thiểu:

- đúng 15 lesson ID duy nhất, thứ tự 1–15;
- đúng ba checkpoint và một cấu hình đề mô phỏng;
- tất cả bài có tiêu đề, mục tiêu, thời lượng và các bước bắt buộc phù hợp;
- mọi Card ID, asset ID, grammar ID, question ID và step ID là duy nhất trong phạm vi quy định;
- mọi đường dẫn media tồn tại, checksum và thời lượng hợp lệ;
- 123 file audio nguồn đều được phân loại là dùng, lưu trữ nguồn, hoặc cố ý không đưa vào runtime với lý do;
- không có audio runtime mồ côi;
- pinyin, Hán tự và nghĩa Việt bắt buộc không rỗng;
- final assessment có đúng một đáp án cho mỗi câu và không rò đáp án trong payload công khai;
- writing characters có dữ liệu nét hoặc fallback được khai báo;
- mapping bài–audio–trang nguồn đầy đủ để kiểm tra lại;
- từ ngoài HSK 1 được gắn nhãn.

## 14. Chiến lược kiểm thử

### 14.1. Unit và content tests

- Schema parser và validator cho course, lesson, checkpoint và media manifest.
- Tính trạng thái theo điểm: `<70`, `70–79`, `>=80`.
- Luật resume, revision, queue, idempotency và course version.
- Sinh câu hỏi, chấm điểm và không lộ đáp án trước nộp.
- Mapping lesson deck, writing character và review item.

### 14.2. Component

- Course roadmap và các trạng thái.
- Thanh bước desktop/mobile và resume đúng bước.
- Audio player, tốc độ, transcript toggles và fallback.
- Vocabulary, dialogue, grammar practice, writing integration.
- Trạng thái lưu, chờ đồng bộ, conflict và lỗi.
- Assessment submit và result review.

### 14.3. Integration

- Migration mới từ database trống và nâng cấp database hiện tại.
- Seed 15 official decks chạy lặp lại không nhân đôi hoặc đổi Card ID.
- Cách ly progress giữa hai user.
- Transaction submit cập nhật điểm, progress và review queue đúng một lần.
- Khởi động lại API/PostgreSQL vẫn giữ progress.
- Media/content version khớp Docker image.

### 14.4. End-to-end

- Đăng ký → bắt đầu HSK 1 → học một bước → đóng/mở lại → tiếp tục đúng vị trí.
- Học đủ một bài → nộp → dashboard và roadmap cập nhật.
- Bài dưới 70% thành `Cần ôn`; bài từ 80% thành `Nắm vững`.
- Mất mạng khi lưu → `Đang chờ đồng bộ` → kết nối lại → lưu một lần.
- Flashcard/review/writing mở đúng bộ/chữ của bài.
- Hoàn thành checkpoint.
- Mở và nộp đề mô phỏng có audio.
- Tài khoản B không đọc hoặc thay đổi progress của tài khoản A.

### 14.5. Gate bàn giao

- content validation;
- lint;
- TypeScript typecheck;
- unit/component tests;
- PostgreSQL integration tests;
- production build;
- Docker Compose image build và health checks;
- E2E trên Docker;
- kiểm tra final resource cleanup và dev stack vẫn healthy.

## 15. Trình tự triển khai được đề xuất

Việc triển khai dùng lát cắt hoàn chỉnh nhưng bản bàn giao cuối bao gồm toàn bộ khóa học:

1. Nền tảng content schema, validator, models progress và API.
2. Course shell, roadmap, lesson workspace và dashboard resume.
3. Nhập và kiểm tra bài 1 như lát cắt đầy đủ với audio, writing và assessment.
4. Xác minh kiến trúc bằng unit, integration và E2E.
5. Nhập bài 2–5 và checkpoint 1.
6. Nhập bài 6–10 và checkpoint 2.
7. Nhập bài 11–15 và checkpoint 3.
8. Tích hợp bài 16 vào Exam.
9. Chạy validator toàn nguồn, gate đầy đủ và rà soát độc lập.

## 16. Tiêu chí chấp nhận

- Người dùng đăng nhập thấy HSK 1 và bắt đầu khóa học được.
- Có đủ 15 bài, ba checkpoint và bài 16 mô phỏng.
- Mỗi bài có các phần đã duyệt và đúng audio nguồn.
- Người dùng có thể ẩn/hiện Hán tự, pinyin, bản dịch và điều chỉnh tốc độ audio.
- Flashcard, ôn tập, luyện viết và thi được mở đúng ngữ cảnh bài.
- Progress tự lưu, resume đúng bước và tồn tại qua restart Docker.
- Trạng thái `Cần ôn`, `Đã học`, `Nắm vững` đúng ngưỡng.
- Dữ liệu hai tài khoản được cách ly.
- Thư mục HSK1 nguồn không bị thay đổi.
- Validator phát hiện nội dung/media thiếu hoặc sai trước phát hành.
- Giao diện responsive, có keyboard/focus/transcript và không phụ thuộc font/CDN ngoài.
- Tất cả gate kiểm thử và Docker đều xanh trước bàn giao.
