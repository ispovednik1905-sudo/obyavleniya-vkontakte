export const backendMessages = {
  post: {
    sourceLine: 'Объявление из ВКонтакте',
    vkLinkLine: (url) => `Открыть объявление во ВКонтакте: ${url}`,
    priceFree: 'Цена: Бесплатно',
    priceLine: (price) =>
      price === null || price === undefined
        ? 'Цена: Бесплатно'
        : `Цена: ${Number(price).toLocaleString('ru-RU')} ₽`,
    categoryLine: (label, subcategory) =>
      `Категория: ${label}${subcategory ? ` / ${subcategory}` : ''}`,
    phoneLine: (phone) => `Телефон: ${phone}`,
    sellerLine: (name) => `Продавец: ${name}`,
    ageLine: (rating) => `Возрастная маркировка: ${rating}`,
    vkTitleLine: (title) => `📌 ${title}`,
    vkPriceLine: (price) =>
      price === null || price === undefined
        ? '💰 Цена: Бесплатно'
        : `💰 Цена: ${Number(price).toLocaleString('ru-RU')} ₽`,
    vkCategoryLine: (label, subcategory) =>
      `📂 Категория: ${label}${subcategory ? ` / ${subcategory}` : ''}`,
    vkPhoneLine: (phone) => `📞 Телефон: ${phone}`,
    vkSellerLine: (name) => `👤 Продавец: ${name}`,
    vkAgeLine: (rating) => `🔹 Возрастная маркировка: ${rating}`,
    soldLine: 'ПРОДАНО',
  },
  buttons: {
    sellerProfile: 'Профиль продавца во ВКонтакте',
    openListing: 'Открыть объявление во ВКонтакте',
    openApp: 'Подать объявление во ВКонтакте',
  },
  alerts: {
    syncError: (message) => `Ошибка публикации: ${message}`,
    deleteFailed: (platform, listingId) =>
      `Не удалось удалить публикацию ${platform} для объявления ${listingId}`,
  },
  adminNotifications: {
    complaint: ({ listingId, title, reporterId, reporterName, reason, count, thresholdReached }) =>
      [
        `Новая жалоба на объявление #${listingId} «${title}».`,
        `Причина: ${reason}`,
        `Автор: ${reporterName ? `${reporterName} (id${reporterId})` : `id${reporterId}`}`,
        `Всего жалоб: ${count}${
          thresholdReached ? ' — достигнут порог, объявление скрыто до проверки.' : ''
        }`,
        'Откройте раздел «Админка» → «Жалобы» / «Модерация».',
      ].join('\n'),
  },
  chatNotifications: {
    newMessage: ({ senderName, listingTitle, body }) =>
      [
        `Новое сообщение от ${senderName}${listingTitle ? ` по объявлению «${listingTitle}»` : ''}.`,
        body.slice(0, 500),
        'Ответьте в приложении «Объявления ВКонтакте» → «Чаты».',
      ].join('\n'),
  },
};