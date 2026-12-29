select '== low ratings, 2 or lower, newest first' as section;
select
  created_at,
  left(regexp_replace(page, '[^A-Za-z0-9/_-]', '', 'g'), 40) as page,
  rating,
  comment is not null and length(trim(comment)) > 0 as has_comment,
  email is not null and length(trim(email)) > 0 as wants_reply,
  input_format,
  file_format,
  outcome
from emoji_feedback
where rating <= 2
  and created_at >= now() - make_interval(hours => 24)
order by created_at desc
limit 50;
