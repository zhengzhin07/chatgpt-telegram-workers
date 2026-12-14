export interface ToolkitPageContent {
    text: string;
    rows?: readonly (readonly (readonly [label: string, action: string])[])[];
    links?: readonly (readonly [label: string, url: string])[];
    parent?: string;
}

export const IOS_SOURCES = [
    ['🧪 TestFlight của Apple', 'https://testflight.apple.com/'],
    ['🎬 VLC cho iPhone và iPad', 'https://www.videolan.org/vlc/download-ios.html'],
    ['⌨️ iSH cho iPhone và iPad', 'https://ish.app/'],
] as const;

export const RULES_SAMPLE = [
    '📌 Mẫu nội quy để nhóm tham khảo',
    '1. Tranh luận về ý kiến, giữ lịch sự với người nói.',
    '2. Khi chia sẻ file, ghi rõ tên, phiên bản và nguồn để người tải dễ kiểm tra.',
    '3. Gom câu hỏi cùng chủ đề vào một lượt. Dùng trả lời tin nhắn để câu chuyện dễ theo dõi.',
    '4. Xin phép quản trị viên trước khi quảng cáo hoặc gửi link mời nhóm khác.',
].join('\n\n');

export const QUOTES = [
    'Mệt thì ngồi xuống một chút. Đường còn đó, đâu có chạy mất.',
    'Bạn có thể đi chậm. Hôm nay tiến được một bước cũng đáng tính rồi.',
    'Đừng dành cả ngày để đoán người ta nghĩ gì. Pha cho mình một ly nước trước đã.',
    'Có hôm điều tử tế nhất bạn làm được là cho mình thêm thời gian.',
    'Việc khó cứ chia nhỏ ra. Mình ngồi đây, bạn bắt đầu phần đầu thôi.',
    'Làm được một trang hôm nay thì ngày mai bạn có một trang để sửa. Thế là tiến rồi.',
    'Cất điện thoại xuống một bài nhạc thôi. Xem đầu óc mình muốn nghĩ gì khi được yên.',
    'Ghi lại câu hỏi bạn đang ngại hỏi. Đọc trên giấy, nó thường dễ nói hơn.',
    'Tối nay bạn có thể để dành một việc cho ngày mai. Chừa chỗ cho một giấc ngủ ngon nữa.',
    'Trước khi bảo mình lười, thử xem công việc đó có đang quá mơ hồ không. Viết ra bước đầu tiên đi.',
    'Đang bực thì giữ tin nhắn trong ô soạn một lát. Mai đọc lại, bạn sẽ tự chọn lời mình muốn nói.',
    'Chọn một việc nhỏ mà bạn có thể làm trong năm phút. Cứ làm xong việc đó trước đã.',
] as const;

const puzzles = [
    {
        question: 'Ba người bạn chia đều 12 viên kẹo. Mỗi người ăn 1 viên. Còn lại bao nhiêu viên?',
        options: ['8 viên', '9 viên', '11 viên'],
        correct: 1,
        explanation: 'Mỗi người ăn một viên nên tổng cộng mất 3 viên. 12 − 3 = 9.',
    },
    {
        question: 'Điền số tiếp theo: 2, 5, 9, 14, …',
        options: ['18', '19', '20'],
        correct: 2,
        explanation: 'Mỗi bước tăng lần lượt 3, 4, 5. Bước kế tiếp tăng 6, ta được 20.',
    },
    {
        question: 'Bạn đặt hẹn từ 19:45 đến 20:20. Cuộc hẹn kéo dài bao lâu?',
        options: ['25 phút', '35 phút', '45 phút'],
        correct: 1,
        explanation: '15 phút đến 20:00, rồi thêm 20 phút nữa. Tổng cộng 35 phút.',
    },
    {
        question: 'Một tấm thiệp gập đôi rồi gập đôi lần nữa. Mở ra, các nếp gấp chia thiệp thành mấy phần bằng nhau?',
        options: ['4 phần', '3 phần', '2 phần'],
        correct: 0,
        explanation: 'Mỗi lần gập đôi làm số phần tăng gấp đôi. Hai lần cho 2 × 2 = 4 phần.',
    },
    {
        question: 'Hôm nay là thứ Sáu. Sau đúng 10 ngày nữa là thứ mấy?',
        options: ['Chủ nhật', 'Thứ Hai', 'Thứ Ba'],
        correct: 1,
        explanation: 'Sau 7 ngày lại là thứ Sáu. Thêm 3 ngày nữa thì đến thứ Hai.',
    },
    {
        question: 'Một hình vuông có cạnh 6 cm. Nếu tăng cạnh lên 7 cm, chu vi tăng bao nhiêu?',
        options: ['1 cm', '2 cm', '4 cm'],
        correct: 2,
        explanation: 'Cả bốn cạnh đều dài thêm 1 cm, nên chu vi tăng 4 cm.',
    },
] as const;

export function puzzlePage(action: string, now = Date.now()): ToolkitPageContent | null {
    const match = /^quiz(?:_(\d+)(?:_(\d+))?)?$/.exec(action);
    if (!match) {
        return null;
    }
    const day = Math.floor((now + 7 * 60 * 60 * 1000) / (24 * 60 * 60 * 1000));
    const index = match[1] === undefined ? day % puzzles.length : Number(match[1]);
    const puzzle = puzzles[index];
    if (!puzzle) {
        return null;
    }
    const choice = match[2] === undefined ? null : Number(match[2]);
    const title = `🧠 Đố vui ${index + 1}/${puzzles.length}`;
    if (choice === null) {
        return {
            text: `${title}\n\n${puzzle.question}`,
            rows: puzzle.options.map((label, option) => [[label, `quiz_${index}_${option}`]]),
            parent: 'games',
        };
    }
    if (choice < 0 || choice >= puzzle.options.length) {
        return null;
    }
    return {
        text: `${title}\n\n${puzzle.question}\n\n${choice === puzzle.correct ? '🎉 Đúng rồi.' : '💡 Đáp án là ' + puzzle.options[puzzle.correct] + '.'}\n${puzzle.explanation}`,
        rows: [[['Câu tiếp theo ›', `quiz_${(index + 1) % puzzles.length}`]]],
        parent: 'games',
    };
}

export const CONTENT_PAGES: Readonly<Record<string, ToolkitPageContent>> = {
    ios_lab: {
        text: [
            '📱 Góc iPhone',
            'Kiểm tra app có hợp với bản iOS của máy, xem bản phát hành Apple vừa đăng hoặc tìm đúng phiên bản trong kho IPA.',
            'Muốn đổi giao diện? Mục Widget và Phím tắt có công thức làm ngay trên iPhone.',
        ].join('\n\n'),
        rows: [
            [
                ['🔎 App Store VN', 'ios_apps'],
                ['📦 Tìm trong kho IPA', 'ios_ipa'],
            ],
            [
                ['🆕 Bản iOS mới', 'ios_releases'],
                ['🔗 Kiểm tra link', 'ios_links'],
            ],
            [
                ['✨ Widget & Phím tắt', 'ios_shortcuts'],
                ['🍏 Nguồn app iOS', 'ios'],
            ],
        ],
    },
    ios_apps: {
        text: [
            '🔎 App Store Việt Nam',
            'Chọn gợi ý để xem tên app, giá tải và iOS tối thiểu từ Apple.',
            'Tìm app khác bằng /appvn tên ứng dụng. Muốn so với máy đang dùng, gửi /checkapp 1523682319 17.6 hoặc thay ID bằng link App Store.',
        ].join('\n\n'),
        rows: [
            [
                ['✨ Widget trang trí', 'ios_widget_apps'],
                ['🎬 Dựng clip CapCut', 'ios_video_apps'],
            ],
            [['📷 Chỉnh ảnh Lightroom', 'ios_photo_apps']],
        ],
        parent: 'ios_lab',
    },
    ios_ipa: {
        text: [
            '📦 Tìm trong kho IPA của bot',
            'Gõ /timipa tên ứng dụng hoặc thêm số phiên bản. Ví dụ /timipa 3105 3.0.',
            'Trong nhóm, tên file là nút mở chat riêng. Khi Telegram hiện nút Start, bấm để bot gửi tệp.',
        ].join('\n\n'),
        parent: 'ios_lab',
    },
    ios_links: {
        text: [
            '🔗 Kiểm tra link trước khi chia sẻ',
            'Gửi /linkios kèm đường dẫn để xem tên miền, nhận diện App Store, TestFlight hoặc Phím tắt iCloud và bỏ các tham số theo dõi phổ biến.',
            'Bấm nút dưới để thử với một link App Store có tham số UTM.',
        ].join('\n\n'),
        rows: [[['Thử làm sạch link', 'ios_link_example']]],
        parent: 'ios_lab',
    },
    ios_shortcuts: {
        text: [
            '✨ Làm đẹp và dùng iPhone gọn hơn',
            'Chọn một thiết lập bên dưới. Các bước dùng tính năng sẵn có trên máy và có thể chỉnh theo sở thích của bạn.',
        ].join('\n\n'),
        rows: [
            [
                ['🧸 Màn hình nhỏ xinh', 'ios_widgets'],
                ['🖼 Phím tắt ảnh JPG', 'ios_jpg'],
            ],
            [['🎧 Tập trung khi học', 'ios_focus']],
        ],
        links: [['Hướng dẫn Phím tắt của Apple', 'https://support.apple.com/guide/shortcuts/welcome/ios']],
        parent: 'ios_lab',
    },
    ios_widgets: {
        text: [
            '🧸 Bố trí một màn hình gọn',
            'Chạm giữ Màn hình chính đến khi các biểu tượng rung. Mở Sửa → Thêm tiện ích nếu phiên bản iOS của bạn có nút Sửa.',
            'Thêm một widget Ảnh nhỏ ở trên và một widget Lịch ngay dưới. Chừa hàng cuối cho app hay mở như camera, nhạc và Telegram.',
            'Nếu muốn đổi kiểu chữ hoặc chọn ảnh cụ thể, thử tìm Widgetsmith trong App Store.',
        ].join('\n\n'),
        rows: [[['🔎 Tra Widgetsmith', 'ios_widget_apps']]],
        parent: 'ios_shortcuts',
    },
    ios_jpg: {
        text: [
            '🖼 Phím tắt đổi ảnh sang JPG',
            '1. Trong app Phím tắt, bấm + rồi thêm tác vụ Chọn ảnh.',
            '2. Thêm Chuyển đổi hình ảnh và chọn JPEG.',
            '3. Thêm Lưu tệp hoặc Lưu vào album ảnh. Đặt tên phím tắt là Xuất JPG.',
            'Khi cần gửi ảnh cho máy không đọc HEIC, chạy phím tắt rồi chọn ảnh muốn đổi.',
        ].join('\n\n'),
        parent: 'ios_shortcuts',
    },
    ios_focus: {
        text: [
            '🎧 Một giờ tập trung',
            'Trong Cài đặt → Tập trung, tạo một chế độ tên Học. Chọn người và ứng dụng bạn muốn nhận thông báo.',
            'Thêm lịch theo giờ học hoặc bật chế độ Học từ Trung tâm điều khiển khi bắt đầu.',
            'Bạn có thể chọn một trang Màn hình chính chỉ có Ghi chú, Lịch và Nhạc để mở nhanh trong lúc học.',
        ].join('\n\n'),
        links: [['Hướng dẫn iPhone của Apple', 'https://support.apple.com/vi-vn/guide/iphone/welcome/ios']],
        parent: 'ios_shortcuts',
    },
    photos: {
        text: [
            '🖼 Góc ảnh Việt Nam',
            'Vịnh Hạ Long nhìn từ mặt nước và những góc phố Hội An. Mở bộ sưu tập để xem ảnh, tên tác giả và giấy phép.',
            'Tự tìm một chủ đề khác bằng /timanh phố cổ hoặc /timanh hoa sen.',
        ].join('\n\n'),
        links: [
            ['Vịnh Hạ Long — ảnh nổi bật', 'https://commons.wikimedia.org/wiki/File:Halong_Bay_in_Vietnam.jpg'],
            ['Bộ sưu tập ảnh Vịnh Hạ Long', 'https://commons.wikimedia.org/wiki/Category:Ha_Long_Bay'],
            ['Bộ sưu tập ảnh Hội An', 'https://commons.wikimedia.org/wiki/Category:H%E1%BB%99i_An'],
        ],
        rows: [[['🔎 Tìm ảnh hoa sen', 'lotus']]],
        parent: 'tools',
    },
    films: {
        text: [
            '🎬 Bốn phim anime cho một buổi tối',
            '• Look Back (2024) — Hai bạn trẻ tìm thấy tiếng nói của mình qua những trang manga.',
            '• Your Name (2016) — Nếu bạn thích một câu chuyện tình cảm đan với bí ẩn.',
            '• Spirited Away (2001) — Một chuyến lạc vào thế giới kỳ ảo.',
            '• Kiki’s Delivery Service (1989) — Nhẹ nhàng, hợp hôm muốn nghỉ đầu óc.',
            'Mở tên phim để xem thông tin trên Wikidata. Gõ /timphim kèm tên để tra phim khác.',
        ].join('\n\n'),
        links: [
            ['Look Back', 'https://www.wikidata.org/wiki/Q127526724'],
            ['Your Name', 'https://www.wikidata.org/wiki/Q21697406'],
            ['Spirited Away', 'https://www.wikidata.org/wiki/Q155653'],
            ['Kiki’s Delivery Service', 'https://www.wikidata.org/wiki/Q196602'],
        ],
        parent: 'tools',
    },
    rates: {
        text: '💱 Đổi tiền nhanh\n\nChọn một cặp để xem tỷ giá tham khảo mới nhất từ Frankfurter. Đổi số tiền khác bằng /tien 250 USD VND.',
        rows: [
            [
                ['10 USD → VND', 'rate_usd'],
                ['1.000 JPY → VND', 'rate_jpy'],
            ],
            [['10 EUR → VND', 'rate_eur']],
        ],
        links: [['Nguồn dữ liệu Frankfurter', 'https://frankfurter.dev/']],
        parent: 'tools',
    },
    media_examples: {
        text: [
            '📎 Thử với một ảnh hoặc tệp',
            '• Gửi ảnh thời khóa biểu, trả lời chính ảnh đó bằng /ocr để chép lại chữ.',
            '• Trả lời file bằng /fileinfo để xem dung lượng, hoặc /taive để bot gửi lại file.',
            '• Trả lời nhãn dán bằng /sticker. Bạn cũng có thể dùng tệp PNG/WebP tối đa 512 KB.',
            '• Gõ /viettay kèm lời nhắn. Nút bên dưới tạo một tấm thiệp mẫu để bạn mở thử.',
        ].join('\n\n'),
        rows: [[['✍️ Tạo thiệp mẫu', 'sample_card']]],
        parent: 'tools',
    },
    note_examples: {
        text: [
            '📒 Mẫu ghi chú để bắt đầu',
            '⭐ Việc hôm nay\n/luughi homnay | Chọn 3 việc cần làm. Gạch từng việc sau khi xong.',
            '🎬 Phim để dành\n/luughi phim | Your Name, Spirited Away, Kiki’s Delivery Service',
            '📎 Theo dõi bản cập nhật\n/luughi capnhat | Tên app, phiên bản, ngày kiểm tra và nguồn chính thức.',
            'Bạn có thể sao chép một dòng, đổi nội dung rồi gửi để lưu vào cuộc chat này.',
        ].join('\n\n'),
        parent: 'notes',
    },
    afk_example: {
        text: '🌙 Báo bận trong nhóm\n\nĐang học hoặc làm việc? Gửi /afk Mình học đến 20h, có việc thì để lại tin nhắn nhé.\n\nKhi ai đó trả lời tin nhắn cũ của bạn, mình sẽ báo bạn đang bận. Dùng /online khi quay lại.',
        parent: 'notes',
    },
    rules_example: {
        text: `${RULES_SAMPLE}\n\nQuản trị viên dùng /datnoiquy kèm bản nội quy đã chỉnh cho nhóm mình.`,
        links: [['Quyền quản trị nhóm Telegram', 'https://core.telegram.org/api/rights']],
        parent: 'group',
    },
    welcome_example: {
        text: [
            '👋 Mẫu chào thành viên',
            '/datchao Chào {ten}, mừng bạn ghé {nhom}! Bạn có thể giới thiệu một sở thích hoặc thứ muốn tìm. Gõ /noiquy để biết cách đăng bài nhé.',
            '🛡 Mẫu bộ lọc\n/tukhoa kho file | Bạn dùng /ipa rồi bấm Lấy File IPA để mở kho nhé.',
            'Quản trị viên chỉnh nội dung mẫu trước khi gửi trong nhóm.',
        ].join('\n\n'),
        parent: 'group',
    },
    prompts: {
        text: [
            '💬 Ba cách nhờ AI ngay hôm nay',
            '📚 Học một chủ đề\nGiải thích DNS bằng ví dụ đời thường cho người mới. Cho mình hai câu tự kiểm tra ở cuối.',
            '📝 Viết thông báo\nSoạn tin ghim cho nhóm chia sẻ ứng dụng. Giọng thân thiện, dưới 80 từ, có chỗ để điền phiên bản và link.',
            '🎨 Lên ý tưởng hình\n/img Một quán nhỏ bên cửa sổ vào buổi mưa, ánh đèn vàng, không chữ, tỉ lệ dọc.',
            'Sao chép mẫu, thay phần cần thiết rồi gửi vào chat. Trong nhóm, hãy gọi tên bot trước nội dung.',
        ].join('\n\n'),
        parent: 'ai',
    },
    ios: {
        text: [
            '🍏 Nguồn iOS chính thức',
            '• TestFlight — Dùng lời mời của nhà phát triển để thử ứng dụng beta.',
            '• VLC — Mở video và âm thanh trên iPhone hoặc iPad.',
            '• iSH — Terminal Linux trên iPhone và iPad.',
            'Mỗi nút mở trang của Apple hoặc của dự án để bạn xem cách cài.',
        ].join('\n\n'),
        links: IOS_SOURCES,
        rows: [[['📱 Mở Góc iPhone', 'ios_lab']]],
        parent: 'tools',
    },
    about_guide: {
        text: [
            '🤍 Dùng bot thoải mái hơn',
            '• Muốn bắt đầu một chủ đề mới? Gửi /new để xóa lịch sử hội thoại bot lưu cho chat hiện tại.',
            '• Muốn lưu điều mình vừa đọc? Gửi /luughi tên | nội dung rồi mở lại bằng /ghichu.',
            '• Muốn rủ bạn bè thử? Chia sẻ hồ sơ bot bằng nút ở mục Ủng hộ.',
        ].join('\n\n'),
        links: [['Chính sách quyền riêng tư Telegram', 'https://telegram.org/privacy']],
        parent: 'about',
    },
};
