ALTER TABLE content_documents
  ADD COLUMN osm_place_ref VARBINARY(960) GENERATED ALWAYS AS
   (CASE WHEN CAST(kind AS BINARY)=_binary'place'
          AND LEFT(CAST(source_reference AS BINARY),4)=_binary'osm:'
    THEN CAST(source_reference AS BINARY) ELSE NULL END) VIRTUAL,
  ADD COLUMN osm_place_dest VARBINARY(640) GENERATED ALWAYS AS
   (IF(osm_place_ref IS NULL,NULL,CAST(destination_id AS BINARY))) VIRTUAL,
  ADD COLUMN osm_place_lang VARBINARY(160) GENERATED ALWAYS AS
   (IF(osm_place_ref IS NULL,NULL,CAST(LOWER(REPLACE(TRIM(locale),'_','-')) AS BINARY))) VIRTUAL,
  ADD UNIQUE INDEX uq_osm_place_identity(osm_place_ref,osm_place_dest,osm_place_lang);
