-- Optional reviewed categories only; old rows remain honestly unattributed.
ALTER TABLE product_events ADD COLUMN campaign TEXT
 CHECK(campaign IS NULL OR campaign IN ('mvp_launch','scheduled_video','notifications','calendly','on_demand'));
CREATE INDEX product_events_campaign ON product_events(campaign,screen,event,received_at)
 WHERE campaign IS NOT NULL;
