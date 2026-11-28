import React from "react";

/* عنوان یک فعالیت: اگر لوگو (PNG بدون پس‌زمینه) دارد، لوگو به‌جای متن نمایش داده
   می‌شود — اسم در alt می‌ماند تا برای صفحه‌خوان و موتور جستجو حفظ شود. */
export default function ActTitle({ p, as: Tag = "h2", className = "", ...rest }) {
  if (p?.logo_url) {
    return (
      <Tag className={`${className} act-title-logo`} {...rest}>
        <img className="act-logo" src={p.logo_url} alt={p.title} draggable={false} />
      </Tag>
    );
  }
  return <Tag className={className} {...rest}>{p?.title}</Tag>;
}
