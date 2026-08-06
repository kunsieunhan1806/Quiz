export type StarterCard = {
  id: string
  hanzi: string
  pinyin: string
  meaningVi: string
  exampleZh: string
  examplePinyin: string
  exampleVi: string
}

const starterContent: readonly Omit<StarterCard, 'id'>[] = [
  { hanzi: '你好', pinyin: 'nǐ hǎo', meaningVi: 'xin chào', exampleZh: '你好，我叫安。', examplePinyin: 'Nǐ hǎo, wǒ jiào Ān.', exampleVi: 'Xin chào, tôi tên là An.' },
  { hanzi: '谢谢', pinyin: 'xièxie', meaningVi: 'cảm ơn', exampleZh: '谢谢老师。', examplePinyin: 'Xièxie lǎoshī.', exampleVi: 'Cảm ơn thầy cô.' },
  { hanzi: '再见', pinyin: 'zàijiàn', meaningVi: 'tạm biệt', exampleZh: '明天再见。', examplePinyin: 'Míngtiān zàijiàn.', exampleVi: 'Ngày mai gặp lại.' },
  { hanzi: '请', pinyin: 'qǐng', meaningVi: 'mời; xin', exampleZh: '请坐。', examplePinyin: 'Qǐng zuò.', exampleVi: 'Mời ngồi.' },
  { hanzi: '对不起', pinyin: 'duìbuqǐ', meaningVi: 'xin lỗi', exampleZh: '对不起，我不知道。', examplePinyin: 'Duìbuqǐ, wǒ bù zhīdào.', exampleVi: 'Xin lỗi, tôi không biết.' },
  { hanzi: '没关系', pinyin: 'méi guānxi', meaningVi: 'không sao', exampleZh: '没关系。', examplePinyin: 'Méi guānxi.', exampleVi: 'Không sao.' },
  { hanzi: '我', pinyin: 'wǒ', meaningVi: 'tôi', exampleZh: '我是学生。', examplePinyin: 'Wǒ shì xuéshēng.', exampleVi: 'Tôi là học sinh.' },
  { hanzi: '你', pinyin: 'nǐ', meaningVi: 'bạn', exampleZh: '你好吗？', examplePinyin: 'Nǐ hǎo ma?', exampleVi: 'Bạn khỏe không?' },
  { hanzi: '他', pinyin: 'tā', meaningVi: 'anh ấy', exampleZh: '他是老师。', examplePinyin: 'Tā shì lǎoshī.', exampleVi: 'Anh ấy là giáo viên.' },
  { hanzi: '她', pinyin: 'tā', meaningVi: 'cô ấy', exampleZh: '她是我朋友。', examplePinyin: 'Tā shì wǒ péngyou.', exampleVi: 'Cô ấy là bạn tôi.' },
  { hanzi: '是', pinyin: 'shì', meaningVi: 'là', exampleZh: '今天是星期一。', examplePinyin: 'Jīntiān shì xīngqī yī.', exampleVi: 'Hôm nay là thứ Hai.' },
  { hanzi: '不', pinyin: 'bù', meaningVi: 'không', exampleZh: '我不是老师。', examplePinyin: 'Wǒ bú shì lǎoshī.', exampleVi: 'Tôi không phải là giáo viên.' },
  { hanzi: '有', pinyin: 'yǒu', meaningVi: 'có', exampleZh: '我有一个朋友。', examplePinyin: 'Wǒ yǒu yí ge péngyou.', exampleVi: 'Tôi có một người bạn.' },
  { hanzi: '没有', pinyin: 'méiyǒu', meaningVi: 'không có', exampleZh: '我没有猫。', examplePinyin: 'Wǒ méiyǒu māo.', exampleVi: 'Tôi không có mèo.' },
  { hanzi: '人', pinyin: 'rén', meaningVi: 'người', exampleZh: '中国人很多。', examplePinyin: 'Zhōngguó rén hěn duō.', exampleVi: 'Người Trung Quốc rất đông.' },
  { hanzi: '中国', pinyin: 'Zhōngguó', meaningVi: 'Trung Quốc', exampleZh: '中国很大。', examplePinyin: 'Zhōngguó hěn dà.', exampleVi: 'Trung Quốc rất lớn.' },
  { hanzi: '越南', pinyin: 'Yuènán', meaningVi: 'Việt Nam', exampleZh: '我在越南学习。', examplePinyin: 'Wǒ zài Yuènán xuéxí.', exampleVi: 'Tôi học ở Việt Nam.' },
  { hanzi: '学生', pinyin: 'xuéshēng', meaningVi: 'học sinh', exampleZh: '她是汉语学生。', examplePinyin: 'Tā shì Hànyǔ xuéshēng.', exampleVi: 'Cô ấy là học sinh tiếng Trung.' },
  { hanzi: '老师', pinyin: 'lǎoshī', meaningVi: 'giáo viên', exampleZh: '老师好。', examplePinyin: 'Lǎoshī hǎo.', exampleVi: 'Chào thầy cô.' },
  { hanzi: '学习', pinyin: 'xuéxí', meaningVi: 'học', exampleZh: '我学习汉语。', examplePinyin: 'Wǒ xuéxí Hànyǔ.', exampleVi: 'Tôi học tiếng Trung.' },
  { hanzi: '汉语', pinyin: 'Hànyǔ', meaningVi: 'tiếng Trung', exampleZh: '汉语不难。', examplePinyin: 'Hànyǔ bù nán.', exampleVi: 'Tiếng Trung không khó.' },
  { hanzi: '名字', pinyin: 'míngzi', meaningVi: 'tên', exampleZh: '你的名字是什么？', examplePinyin: 'Nǐ de míngzi shì shénme?', exampleVi: 'Tên của bạn là gì?' },
  { hanzi: '什么', pinyin: 'shénme', meaningVi: 'gì', exampleZh: '这是什么？', examplePinyin: 'Zhè shì shénme?', exampleVi: 'Đây là gì?' },
  { hanzi: '谁', pinyin: 'shéi', meaningVi: 'ai', exampleZh: '他是谁？', examplePinyin: 'Tā shì shéi?', exampleVi: 'Anh ấy là ai?' },
  { hanzi: '哪儿', pinyin: 'nǎr', meaningVi: 'ở đâu', exampleZh: '你在哪儿？', examplePinyin: 'Nǐ zài nǎr?', exampleVi: 'Bạn ở đâu?' },
  { hanzi: '多少', pinyin: 'duōshao', meaningVi: 'bao nhiêu', exampleZh: '这个多少钱？', examplePinyin: 'Zhè ge duōshao qián?', exampleVi: 'Cái này bao nhiêu tiền?' },
  { hanzi: '今天', pinyin: 'jīntiān', meaningVi: 'hôm nay', exampleZh: '今天我学习。', examplePinyin: 'Jīntiān wǒ xuéxí.', exampleVi: 'Hôm nay tôi học.' },
  { hanzi: '明天', pinyin: 'míngtiān', meaningVi: 'ngày mai', exampleZh: '明天你来吗？', examplePinyin: 'Míngtiān nǐ lái ma?', exampleVi: 'Ngày mai bạn đến không?' },
  { hanzi: '喜欢', pinyin: 'xǐhuan', meaningVi: 'thích', exampleZh: '我喜欢汉语。', examplePinyin: 'Wǒ xǐhuan Hànyǔ.', exampleVi: 'Tôi thích tiếng Trung.' },
  { hanzi: '朋友', pinyin: 'péngyou', meaningVi: 'bạn bè', exampleZh: '你是我朋友。', examplePinyin: 'Nǐ shì wǒ péngyou.', exampleVi: 'Bạn là bạn của tôi.' },
]

export function officialStarterCardId(index: number): string {
  return `00000000-0000-4000-8100-${String(index + 1).padStart(12, '0')}`
}

export const hsk1Starter: readonly StarterCard[] = starterContent.map((card, index) => ({
  id: officialStarterCardId(index),
  ...card,
}))
