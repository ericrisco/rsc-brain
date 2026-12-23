-- Saving under a topic with no active entry says whether one was there before. It looks while it holds the topic, so it
-- goes by an index and not through every entry of the brain (entries_topic has only the active ones).
CREATE INDEX entries_topic_past ON entries (brain_id, topic) WHERE topic IS NOT NULL AND state <> 'active';
