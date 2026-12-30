// Independent expectations for inputs never given to the learners.
export function* cases() {
  const words = [
    ['學習', '学习'],
    ['畫圖', '画图'],
    ['圖書館', '图书馆'],
    ['劇場', '剧场'],
    ['環境', '环境'],
    ['資料庫', '资料库'],
    ['網頁', '网页'],
    ['歷史', '历史'],
    ['電話', '电话'],
    ['視窗', '视窗'],
  ]
  for (let i = 0; i < 10; i++) {
    const code = i + 4,
      title = '图册 ' + code,
      id = String(code).padStart(3, '0')
    const venue = ['东馆', '西馆', '北馆'][(code - 1) % 3]
    yield { name: 'locate_book', input: { id }, expected: { title, venue } }
    yield { name: 'book_title', input: { id }, expected: { title } }
    yield {
      name: 'simplify_chinese',
      input: { text: words[i][0] },
      expected: { result: words[i][1] },
    }
    yield {
      name: 'part_codes',
      input: { text: 'KIT-' + code + '\nA-01\nkit-' + code + '\na-01' },
      expected: { result: 'a-01\nkit-' + code },
    }
    yield {
      name: 'rank_scores',
      input: { records: 'X\t' + (100 + i) + '\nY\t' + -code + '\nZ\t' + code },
      expected: { ascending: [-code, code, 100 + i, ''].join('\n') },
    }
    const clean = '仓库' + code + '\n码头' + i + '\n'
    yield {
      name: 'review_list',
      input: { items: '码头' + i + '\n仓库' + code + '\n码头' + i },
      expected: { clean, entries: '2', bytes: String(Buffer.byteLength(clean)) },
    }
  }
}
